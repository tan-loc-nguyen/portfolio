#!/usr/bin/env bash
# Race check for reserve_spend (spec D18, Task 2.3): the one thing pgTAP cannot prove, because it
# runs in a single session. Fires many reservations in parallel through PostgREST (as service_role,
# the way the Edge Function calls them) and checks the month's advisory lock really serializes them:
#   1. 40 parallel reservations of $0.30 under a cap of baseline + $1.00 -> exactly 3 succeed.
#   2. 60 parallel reservations of mixed sizes under a cap of baseline + $1.00 -> the month's total
#      never exceeds the cap (and the three sizes together would, so the lock decides who fits).
#   3. Deterministic proof that the lock is what serializes: another session holds the month's
#      advisory lock for 6 s; a reservation made meanwhile must wait for it (and then succeed).
# Rounds 1-2 alone do NOT prove the lock: the check-then-insert window is microseconds wide and
# the race did not show even with the lock removed (tried with 40 and 300 parallel calls); round 3
# fails immediately without the lock (the reservation returns in ~20 ms instead of waiting).
# Run on the local stack only (it refuses any other host):
#   pnpm db:start && pnpm db:reset && pnpm db:test:concurrency
# It leaves the ledger as it found it: it deletes exactly the entries it created, also on failure.
set -uo pipefail
cd "$(dirname "$0")/../../.."

STATUS_JSON="$(pnpm --silent exec supabase status --env 2>/dev/null)"
json() { node -e 'const o=JSON.parse(process.argv[1]);console.log(o[process.argv[2]]??"")' "$STATUS_JSON" "$1"; }
REST_URL="$(json REST_URL)"
KEY="$(json SERVICE_ROLE_KEY)"
if [[ -z "$REST_URL" || -z "$KEY" ]]; then echo "FAIL: local stack is not running (pnpm db:start)"; exit 1; fi
case "$REST_URL" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "FAIL: refusing to run against $REST_URL (local stack only)"; exit 1 ;;
esac

WORK="$(mktemp -d)"
IDS="$WORK/ids"
: > "$IDS"
cleanup() {
  if [[ -s "$IDS" ]]; then
    list="$(sed "s/.*/'&'/" "$IDS" | paste -sd, -)"
    pnpm --silent exec supabase db query "delete from public.spend_entries where id in ($list)" >/dev/null 2>&1 \
      || echo "WARN: could not delete the test entries; ids are in $IDS"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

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
  cat "$out"/* | grep -v '^null$' | grep -E '^"[0-9a-f-]{36}"$' | tr -d '"' >> "$IDS"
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

# Round 1: floor(1.00 / 0.30) = 3 fit.
run_round one "$CAP" $(for _ in $(seq 40); do echo 0.30; done)
check "round 1: reservations that succeeded" "$ROUND_OK" 3
check "round 1: reservations refused (null)" "$ROUND_NULL" 37
check "round 1: errors" "$ROUND_BAD" 0
TOTAL="$(rpc month_spend '{}')"
check "round 1: month_spend = baseline + 0.90" "$(awk -v t="$TOTAL" -v b="$BASE" 'BEGIN { printf "%.6f", t - b }')" "0.900000"

# Round 2: on top of round 1 (0.10 left): 60 calls of 0.35 / 0.20 / 0.05 compete for it.
# Whatever order they run in, the total must stay within the cap.
run_round two "$CAP" $(for _ in $(seq 20); do echo 0.35 0.20 0.05; done)
check "round 2: errors" "$ROUND_BAD" 0
TOTAL="$(rpc month_spend '{}')"
check "round 2: month_spend never above the cap" "$(awk -v t="$TOTAL" -v c="$CAP" 'BEGIN { print (t <= c + 0) ? "within cap" : "OVER CAP" }')" "within cap"
echo "round 2: $ROUND_OK succeeded, month_spend = $TOTAL"

# Round 3. The lock key must match reserve_spend: (18018, UTC year * 12 + UTC month).
KEY_SQL="18018, extract(year from now() at time zone 'utc')::int * 12 + extract(month from now() at time zone 'utc')::int"
pnpm --silent exec supabase db query \
  "do \$\$ begin perform pg_advisory_xact_lock($KEY_SQL); perform pg_sleep(6); end \$\$" >/dev/null 2>&1 &
HOLDER=$!
held=0
for _ in $(seq 20); do
  n="$(pnpm --silent exec supabase db query "select count(*) as n from pg_locks where locktype = 'advisory' and classid = 18018 and granted" 2>/dev/null | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
  if [[ "${n:-0}" -ge 1 ]]; then held=1; break; fi
  sleep 0.2
done
check "round 3: another session holds the month lock" "$held" 1
START="$(python3 -c 'import time;print(time.time())')"
# (the cap is raised by $1: rounds 1-2 filled the previous one, and the point here is the wait, not the cap)
BODY="$(rpc reserve_spend "{\"p_amount\": 0.01, \"p_cap\": $(awk -v c="$CAP" 'BEGIN { printf "%.6f", c + 1 }')}")"
ELAPSED="$(python3 -c "import time;print(round(time.time() - $START, 2))")"
echo "$BODY" | tr -d '"' | grep -E '^[0-9a-f-]{36}$' >> "$IDS"
check "round 3: the reservation waited for the lock (>= 1 s)" "$(awk -v e="$ELAPSED" 'BEGIN { print (e >= 1) ? "waited" : "DID NOT WAIT" }')" "waited"
check "round 3: ... and succeeded afterwards" "$(echo "$BODY" | grep -cE '^"[0-9a-f-]{36}"$')" 1
echo "round 3: waited $ELAPSED s"
wait "$HOLDER" 2>/dev/null

exit "$fail"
