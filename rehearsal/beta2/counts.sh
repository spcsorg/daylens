#!/bin/bash
set -euo pipefail
db="$1"; q() { sqlite3 -readonly -cmd ".timeout 5000" "$db" "$1"; }
if [ ! -e "$db-shm" ]; then [ ! -s "$db-wal" ] || { echo "a WAL without its shm: $db"; exit 1; }; uri="file:$(printf %s "$db" | sed 's/ /%20/g')?immutable=1"; q() { sqlite3 -readonly "$uri" "$1"; }; fi
echo "integrity $(q 'PRAGMA integrity_check;' | head -1)"
echo "schema $(q "SELECT value FROM meta WHERE key='schema_version'")"
q "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'search_%' AND name<>'search' ORDER BY 1" | while read -r t; do echo "$t $(q "SELECT count(*) FROM \"$t\"")"; done
echo "search_docs $(q 'SELECT count(*) FROM search_docs')"
echo "days $(q "SELECT count(DISTINCT date(start_wall_ms/1000,'unixepoch','localtime')) FROM intervals")"
echo "recorded_minutes $(q "SELECT sum(end_wall_ms-start_wall_ms)/60000 FROM intervals")"
echo "first_ms $(q 'SELECT min(event_wall_ms) FROM observations')"
