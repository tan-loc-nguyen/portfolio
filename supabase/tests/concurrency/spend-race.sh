#!/usr/bin/env bash
# Race check for reserve_spend (spec D18, Task 2.3): the one thing pgTAP cannot prove, because it
# runs in a single session. Fires many reservations in parallel through PostgREST (as service_role,
# the way the Edge Function calls them) and checks the month's advisory lock really serializes them:
#   1. 40 parallel reservations of $0.30 under a cap of baseline + $1.00 -> exactly 3 succeed.
#   2. 60 parallel reservations of mixed sizes under a cap of baseline + $1.00 -> the month's total
#      never exceeds the cap (and the three sizes together would, so the lock decides who fits).
#   3. Deterministic proof that the lock is what serializes: another session holds the month's
#      advisory lock for 6 s; a reservation made meanwhile must wait for it (and then succeed).
#   3b. Deterministic proof of the ORDER (lock first, then read the sum): the holder takes the lock,
#      inserts a committed-on-release $0.60 reservation, and sleeps. A $0.60 reservation under a cap
#      of baseline + $1.00 made meanwhile must wait and then return null, because after the lock is
#      granted it sees the holder's row. If the sum were read BEFORE the lock, it would read the
#      stale total and return an id (over the cap).
# Rounds 1-2 alone do NOT prove the lock: the check-then-insert window is microseconds wide and
# the race did not show even with the lock removed (tried with 40 and 300 parallel calls); round 3
# fails immediately without the lock (the reservation returns in ~20 ms instead of waiting), and
# round 3b fails if the lock is moved below the sum.
# Run on the local stack only (it refuses any other host):
#   pnpm db:start && pnpm db:reset && pnpm db:test:concurrency
# It leaves the ledger as it found it: on exit (also on failure, Ctrl-C or kill) it deletes the entries
# it created: every uuid found in its work dir, the fixed id of round 3b, and anything created since the
# script started (a request cut off mid-flight can still commit a row we never saw the id of).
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
START_EPOCH="$(python3 -c 'import time;print(time.time())')"
HOLD_ID="00000000-0000-0000-0000-00000000f3b3" # the row inserted by the lock holder of round 3b
HOLDER_RUNNING=0
lock_held() { # 0 when some session holds a month lock (classid 18018)
  local n
  n="$(pnpm --silent exec supabase db query "select count(*) as n from pg_locks where locktype = 'advisory' and classid = 18018 and granted" 2>/dev/null | grep -o '"n": [0-9]*' | grep -o '[0-9]*$')"
  [[ "${n:-0}" -ge 1 ]]
}
# Deletes every uuid recorded in the work dir (responses of all rounds) and the holder's fixed id.
# Ids are read from the response files, not collected after `wait`, so an interrupted run is cleaned too.
cleanup() {
  trap - EXIT INT TERM
  jobs -p | xargs kill 2>/dev/null
  # A killed holder's statement still runs to its end on the server (and then commits its row):
  # wait until the lock is free before deleting.
  if [[ "$HOLDER_RUNNING" == 1 ]]; then
    for _ in $(seq 30); do lock_held || break; sleep 1; done
    sleep 2 # a reservation that was waiting for the lock (its client is gone) commits right after it
  fi
  list="'$HOLD_ID'"
  for id in $(grep -rhoE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$WORK" 2>/dev/null | sort -u); do
    list="$list,'$id'"
  done
  # Also by creation time: a request cut off mid-flight (Ctrl-C) has no response file but may still
  # commit its row. Safe because the script refuses to run anywhere but the local stack.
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

# Rounds 3 and 3b. The lock key must match reserve_spend: (18018, UTC year * 12 + UTC month).
KEY_SQL="18018, extract(year from now() at time zone 'utc')::int * 12 + extract(month from now() at time zone 'utc')::int"
MONTH_SQL="date_trunc('month', now() at time zone 'utc')::date"

# hold_and_reserve <label> <sql the holder runs right after taking the lock> <amount> <cap>
# Starts the holder (one DO block = one transaction: lock, <sql>, sleep 6 s, commit), waits until it
# really holds the lock (polling, no fixed sleep), then times one reserve_spend call made meanwhile.
# The hold is 6 s, not longer: PostgREST cancels a request after ~8 s (statement timeout, 57014), which
# would turn the wait into an error. Polling (about 1-2 s) leaves >= 4 s of waiting to measure.
# Sets HELD, BODY (response) and ELAPSED (seconds the call took); the response is kept in $WORK/<label>.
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

# Round 3: the reservation must wait for the lock, then succeed. (The cap is raised by $1: rounds 1-2
# filled the previous one, and the point here is the wait, not the cap.)
hold_and_reserve r3 "" 0.01 "$(awk -v c="$CAP" 'BEGIN { printf "%.6f", c + 1 }')"
check "round 3: another session held the month lock" "$HELD" 1
check "round 3: the reservation waited for the lock (>= 1 s)" "$(awk -v e="$ELAPSED" 'BEGIN { print (e >= 1) ? "waited" : "DID NOT WAIT" }')" "waited"
check "round 3: ... and succeeded afterwards" "$(echo "$BODY" | grep -cE '^"[0-9a-f-]{36}"$')" 1
echo "round 3: waited $ELAPSED s, response $BODY"

# Round 3b: the holder commits a $0.60 reservation when it releases the lock. With the cap at the
# current total + $1.00, a second $0.60 does not fit once that row is visible: the call must wait,
# then return null. A mutant that reads the sum before taking the lock returns an id instead.
BASE3="$(rpc month_spend '{}')"
CAP3="$(awk -v b="$BASE3" 'BEGIN { printf "%.6f", b + 1 }')"
hold_and_reserve r3b "insert into public.spend_entries (id, month, reserved_usd) values ('$HOLD_ID', $MONTH_SQL, 0.60);" 0.60 "$CAP3"
check "round 3b: another session held the month lock" "$HELD" 1
check "round 3b: the reservation waited for the lock (>= 1 s)" "$(awk -v e="$ELAPSED" 'BEGIN { print (e >= 1) ? "waited" : "DID NOT WAIT" }')" "waited"
check "round 3b: ... and saw the holder's committed row (null: over the cap)" "$BODY" "null"
echo "round 3b: waited $ELAPSED s, response $BODY"

exit "$fail"
