#!/usr/bin/env bash
# Race check for reserve_spend (D18): pgTAP runs in one session, so parallel calls go through PostgREST.
# Rounds 1-2: parallel reservations never exceed the cap. Rounds 3/3b: a held month lock proves the
# lock serialises, and is taken before the sum is read (rounds 1-2 alone did not show the race).
# Local stack only (refuses other hosts): pnpm db:start && pnpm db:reset && pnpm db:test:concurrency
# Contributor-only, bash: macOS, Linux or WSL.
# Cleans up the ledger entries it created on exit, including on failure or kill.
set -uo pipefail
cd "$(dirname "$0")/../../.."

STATUS_JSON="$(pnpm --silent exec supabase status --output-format json 2>/dev/null)"
json() { node -e 'const o=JSON.parse(process.argv[1]);console.log(o[process.argv[2]]??"")' "$STATUS_JSON" "$1"; }
REST_URL="$(json REST_URL)"
KEY="$(json SERVICE_ROLE_KEY)"
if [[ -z "$REST_URL" || -z "$KEY" ]]; then echo "FAIL: local stack is not running (pnpm db:start)"; exit 1; fi
case "$REST_URL" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "FAIL: refusing to run against $REST_URL (local stack only)"; exit 1 ;;
esac

WORK="$(mktemp -d)"
START_EPOCH="$(python3 -c 'import time;print(time.time())')"
HOLD_ID="00000000-0000-0000-0000-00000000f3b3" # the row inserted by the lock holder of round 3b
HOLDER_RUNNING=0
lock_held() { # 0 when some session holds a month lock (classid 18018)
  local n
  n="$(pnpm --silent exec supabase db query -o json "select count(*) as n from pg_locks where locktype = 'advisory' and classid = 18018 and granted" 2>/dev/null | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
  [[ "${n:-0}" -ge 1 ]]
}
# Ids are read from response files so an interrupted run is cleaned too
cleanup() {
  trap - EXIT INT TERM
  jobs -p | xargs kill 2>/dev/null
  # a killed holder still commits on the server: wait for the lock to be free
  if [[ "$HOLDER_RUNNING" == 1 ]]; then
    for _ in $(seq 30); do lock_held || break; sleep 1; done
    sleep 2 # a reservation that was waiting for the lock (its client is gone) commits right after it
  fi
  list="'$HOLD_ID'"
  for id in $(grep -rhoE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$WORK" 2>/dev/null | sort -u); do
    list="$list,'$id'"
  done
  # by creation time too: a request cut off mid-flight may still commit; safe, local stack only
  pnpm --silent exec supabase db query \
    "delete from public.spend_entries where id in ($list) or created_at >= to_timestamp($START_EPOCH)" >/dev/null 2>&1 \
    || echo "WARN: could not delete the test entries; ids are in $WORK"
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

rpc() { # rpc <function> <json body>
  curl -s -X POST "$REST_URL/rpc/$1" -H "apikey: $KEY" -H "Authorization: Bearer $KEY" \
    -H 'Content-Type: application/json' -d "$2"
}

# One parallel round: run_round <label> <cap> <amount>...  (one background call per amount)
run_round() {
  local out="$WORK/$1" cap="$2" i=0; shift 2
  rm -rf "$out"; mkdir -p "$out"
  for amount in "$@"; do
    i=$((i + 1))
    ( rpc reserve_spend "{\"p_amount\": $amount, \"p_cap\": $cap}"; echo ) > "$out/$i" &
  done
  wait
  # A success body is a quoted uuid, a refusal is `null`; anything else is an error.
  ROUND_OK="$(cat "$out"/* | grep -cE '^"[0-9a-f-]{36}"$')"
  ROUND_NULL="$(cat "$out"/* | grep -c '^null$')"
  ROUND_BAD=$(( $# - ROUND_OK - ROUND_NULL ))
}

fail=0
check() { # check <description> <actual> <expected>
  if [[ "$2" == "$3" ]]; then echo "ok   - $1 ($2)"; else echo "FAIL - $1: got $2, expected $3"; fail=1; fi
}

BASE="$(rpc month_spend '{}')"
CAP="$(awk -v b="$BASE" 'BEGIN { printf "%.6f", b + 1 }')"
echo "baseline month_spend = $BASE, cap = $CAP"

# Round 1: floor(1.00 / 0.30) = 3 fit
run_round one "$CAP" $(for _ in $(seq 40); do echo 0.30; done)
check "round 1: reservations that succeeded" "$ROUND_OK" 3
check "round 1: reservations refused (null)" "$ROUND_NULL" 37
check "round 1: errors" "$ROUND_BAD" 0
TOTAL="$(rpc month_spend '{}')"
check "round 1: month_spend = baseline + 0.90" "$(awk -v t="$TOTAL" -v b="$BASE" 'BEGIN { printf "%.6f", t - b }')" "0.900000"

# Round 2: mixed sizes must stay within the cap
run_round two "$CAP" $(for _ in $(seq 20); do echo 0.35 0.20 0.05; done)
check "round 2: errors" "$ROUND_BAD" 0
TOTAL="$(rpc month_spend '{}')"
check "round 2: month_spend never above the cap" "$(awk -v t="$TOTAL" -v c="$CAP" 'BEGIN { print (t <= c + 0) ? "within cap" : "OVER CAP" }')" "within cap"
echo "round 2: $ROUND_OK succeeded, month_spend = $TOTAL"

# Rounds 3 and 3b. The lock key must match reserve_spend: (18018, UTC year * 12 + UTC month).
KEY_SQL="18018, extract(year from now() at time zone 'utc')::int * 12 + extract(month from now() at time zone 'utc')::int"
MONTH_SQL="date_trunc('month', now() at time zone 'utc')::date"

# hold_and_reserve <label> <holder sql> <amount> <cap>: holder takes the lock, runs <sql>, sleeps 6 s;
# the 6 s stays under PostgREST's ~8 s statement timeout. Sets HELD, BODY, ELAPSED.
hold_and_reserve() {
  local label="$1" holder_sql="$2" amount="$3" cap="$4"
  HOLDER_RUNNING=1
  pnpm --silent exec supabase db query \
    "do \$\$ begin perform pg_advisory_xact_lock($KEY_SQL); $holder_sql perform pg_sleep(6); end \$\$" >/dev/null 2>&1 &
  local holder=$!
  HELD=0
  for _ in $(seq 40); do
    if lock_held; then HELD=1; break; fi
    sleep 0.2
  done
  local start
  start="$(python3 -c 'import time;print(time.time())')"
  BODY="$(rpc reserve_spend "{\"p_amount\": $amount, \"p_cap\": $cap}")"
  ELAPSED="$(python3 -c "import time;print(round(time.time() - $start, 2))")"
  echo "$BODY" > "$WORK/$label"
  wait "$holder" 2>/dev/null
  HOLDER_RUNNING=0
}

# Round 3: the reservation must wait for the lock, then succeed (cap raised by $1 for rounds 1-2)
hold_and_reserve r3 "" 0.01 "$(awk -v c="$CAP" 'BEGIN { printf "%.6f", c + 1 }')"
check "round 3: another session held the month lock" "$HELD" 1
check "round 3: the reservation waited for the lock (>= 1 s)" "$(awk -v e="$ELAPSED" 'BEGIN { print (e >= 1) ? "waited" : "DID NOT WAIT" }')" "waited"
check "round 3: ... and succeeded afterwards" "$(echo "$BODY" | grep -cE '^"[0-9a-f-]{36}"$')" 1
echo "round 3: waited $ELAPSED s, response $BODY"

# Round 3b: holder commits $0.60; a second $0.60 must wait then return null (sum read after the lock)
BASE3="$(rpc month_spend '{}')"
CAP3="$(awk -v b="$BASE3" 'BEGIN { printf "%.6f", b + 1 }')"
hold_and_reserve r3b "insert into public.spend_entries (id, month, reserved_usd) values ('$HOLD_ID', $MONTH_SQL, 0.60);" 0.60 "$CAP3"
check "round 3b: another session held the month lock" "$HELD" 1
check "round 3b: the reservation waited for the lock (>= 1 s)" "$(awk -v e="$ELAPSED" 'BEGIN { print (e >= 1) ? "waited" : "DID NOT WAIT" }')" "waited"
check "round 3b: ... and saw the holder's committed row (null: over the cap)" "$BODY" "null"
echo "round 3b: waited $ELAPSED s, response $BODY"

exit "$fail"
