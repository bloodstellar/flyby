#!/bin/bash
# Makes both contracts, starts a new session of Flyby on this machine, and sends a count on its trip.
# Usage: trip/run.sh NAME [theirs]
#   NAME is a new folder in out/trips. With `theirs`, Flyby's own two contracts make the trip.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -e flyby/gateway/src/main.ts ] || { echo "flyby has to lead to a copy of Flyby's repository with its packages and its engine"; exit 1; }
name=${1:?give the trip a name}
work="$PWD/out/trips/$name"
[ ! -e "$work" ] || { echo "$work is there already"; exit 1; }
umask 077
mkdir -p "$work/home"

if [ "${2:-}" = theirs ]; then
  wasm=flyby/contracts/stellar/flyby_counter.wasm
  rv32a=flyby/contracts/engine/flyby_counter.rv32a
else
  wasm=$work/counter.wasm
  rv32a=$work/counter.rv32a
  contract build stellar_counter "$wasm"
  python3 tool/build.py build counter "$rv32a"
fi

# whatever the session keeps, its keys too, stays in the folder of this trip
export HOME="$work/home" XDG_CONFIG_HOME="$work/home/config" XDG_DATA_HOME="$work/home/data" XDG_CACHE_HOME="$work/home/cache"
root=$PWD
(cd flyby/gateway && exec nice -n 5 node --disable-warning=ExperimentalWarning src/main.ts --network testnet --dir "$work/session" >"$work/session.log" 2>&1) &
session=$!
stop() {
  kill -TERM "$session" 2>/dev/null || true
  wait "$session" 2>/dev/null || true
}
trap stop EXIT
for _ in $(seq 300); do
  grep -q '"kind":"ready"' "$work/session.log" && break
  kill -0 "$session" 2>/dev/null || { tail -5 "$work/session.log"; exit 1; }
  sleep 1
done
node --disable-warning=ExperimentalWarning "$root/trip/trip.mts" "$wasm" "$rv32a" "$work/result.json" | tee "$work/trip.log"
