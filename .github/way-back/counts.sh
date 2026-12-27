#!/usr/bin/env bash
# How many rows each table of the older version holds, and the newest update.
set -euo pipefail
for t in $(cat "$TABLES"); do echo "$t $(psql "$1" -X -Atc "select count(*) from public.$t")"; done
