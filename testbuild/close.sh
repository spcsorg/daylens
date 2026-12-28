#!/bin/bash
# Closes the TEST app and its server, and nothing else: only processes started from this folder.
P="$(cd "$(dirname "$0")" && pwd)"
D="$HOME/Library/Application Support/Daylens Enterprise TEST Server"
APP="$P/Daylens Enterprise TEST.app/Contents"
pids() { ps -axo pid=,command= | awk -v s="$1" '{ pid = $1; sub(/^ *[0-9]+ /, ""); if (index($0, s) == 1) print pid }'; }
all() { pids "$APP/"; pids "$P/server/"; pids "$P/postgres/"; }
for p in $(pids "$APP/MacOS/Daylens Enterprise TEST"); do kill -TERM "$p" 2>/dev/null; done
for i in $(seq 1 60); do [ -z "$(pids "$APP/")" ] && break; sleep 0.25; done
for p in $(pids "$P/server/node $P/serve.cjs"); do kill -TERM "$p" 2>/dev/null; done
for i in $(seq 1 60); do [ -z "$(all)" ] && break; sleep 0.25; done
for p in $(all); do kill -KILL "$p" 2>/dev/null; done
rm -f "$D/ready"
[ -z "$(all)" ] || { echo "Something from Daylens TEST is still running. Restart the Mac to stop it." >&2; exit 1; }
