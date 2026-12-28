#!/usr/bin/env bash
set -uo pipefail
cd new/v2/web
q() { psql -h localhost -U daylens -d "$1" -X -Atc "$2"; }
admin() { q postgres "$1"; }
updates() { q "$1" "select count(*) from drizzle.__drizzle_migrations"; }
content() { for t in $(q daylens "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1"); do echo "$t $(q "$1" "select count(*) from public.$t")"; done; }
others() { admin "select count(*) from pg_stat_activity where datname='$1' and application_name <> 'psql'"; }
tunnel() { ssh -N -i ~/.ssh/k -p 2222 -o ExitOnForwardFailure=yes -L 54329:localhost:5432 localhost & T=$!; for i in $(seq 50); do (echo > /dev/tcp/127.0.0.1/54329) 2>/dev/null && break; sleep .1; done; }
ALL=$(ls drizzle/*.sql | wc -l | tr -d ' ')
SAFE='-c idle_in_transaction_session_timeout=20s -c client_connection_check_interval=5s'
bad=0; fail() { echo "WRONG: $1"; bad=1; }
content daylens > /tmp/was; OLDN=$(updates daylens); echo "before: $OLDN updates; the new version has $ALL"

echo; echo "== The settings reach the server"
cat > show.ts <<'E'
import { connect } from "./lib/db/client";
const { pool } = connect(process.env.DATABASE_URL!);
console.log((await pool.query("select current_setting('idle_in_transaction_session_timeout') as idle, current_setting('client_connection_check_interval') as checks")).rows[0]);
await pool.end();
E
PGOPTIONS="$SAFE" node_modules/.bin/tsx show.ts; rm show.ts

echo; echo "== Not cut, through the tunnel"
createdb -h localhost -U daylens -T daylens whole; tunnel
s=$(date +%s%N); DATABASE_URL=postgres://daylens:daylens@127.0.0.1:54329/whole PGOPTIONS="$SAFE" npm run -s db:migrate; echo "took $((($(date +%s%N)-s)/1000000)) ms, $(updates whole) updates"
content whole | diff /tmp/was - && echo "every older table has the same rows" || fail "rows changed"
kill $T; wait $T 2>/dev/null

echo; echo "== Not cut, 160 ms to the server and back, as from Kigali to Amsterdam"
createdb -h localhost -U daylens -T daylens far
sudo tc qdisc add dev lo root handle 1: prio bands 4 priomap 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
sudo tc qdisc add dev lo parent 1:4 handle 40: netem delay 80ms
sudo tc filter add dev lo protocol ip parent 1: u32 match ip dport 2222 0xffff flowid 1:4
sudo tc filter add dev lo protocol ip parent 1: u32 match ip sport 2222 0xffff flowid 1:4
sudo tc filter add dev lo protocol ipv6 parent 1: u32 match ip6 dport 2222 0xffff flowid 1:4
sudo tc filter add dev lo protocol ipv6 parent 1: u32 match ip6 sport 2222 0xffff flowid 1:4
tunnel; s=$(date +%s%N); DATABASE_URL=postgres://daylens:daylens@127.0.0.1:54329/far PGOPTIONS="$SAFE" npm run -s db:migrate; echo "took $((($(date +%s%N)-s)/1000000)) ms, $(updates far) updates"

# From here the line stays slow, so a cut lands in the middle of the updates.
echo; echo "== Cut at different moments, by killing the tunnel and the command together"
for after in 1 2 3 5 8 12 16 20; do
  d=cut$after; createdb -h localhost -U daylens -T daylens $d; kill $T 2>/dev/null; wait $T 2>/dev/null; tunnel
  (DATABASE_URL=postgres://daylens:daylens@127.0.0.1:54329/$d PGOPTIONS="$SAFE" exec node_modules/.bin/tsx scripts/migrate.ts) > /tmp/$d 2>&1 & M=$!
  sleep $after; open=$(others $d); kill -9 $T $M 2>/dev/null; pkill -9 -f "scripts/migrate.ts" ; wait $T $M 2>/dev/null
  s=$(date +%s%N); for i in $(seq 600); do [ "$(others $d)" = 0 ] && break; sleep .1; done; gone=$((($(date +%s%N)-s)/1000000))
  n=$(updates $d); echo "cut after $after s: $open open before, gone $gone ms later, $n updates"
  [ "$n" = "$OLDN" ] || [ "$n" = "$ALL" ] || fail "$n updates"
  content $d | diff /tmp/was - > /dev/null || fail "rows changed in $d"
  DATABASE_URL=postgres://daylens:daylens@localhost:5432/$d npm run -s db:migrate > /dev/null 2>&1 || fail "second run failed in $d"
  [ "$(updates $d)" = "$ALL" ] && content $d | diff /tmp/was - > /dev/null && echo "  run again: $ALL updates, same rows" || fail "second run left $(updates $d)"
done

silent() { # name, PGOPTIONS
  local d=$1; createdb -h localhost -U daylens -T daylens $d; kill $T 2>/dev/null; wait $T 2>/dev/null; tunnel
  (DATABASE_URL=postgres://daylens:daylens@127.0.0.1:54329/$d PGOPTIONS="$2" exec node_modules/.bin/tsx scripts/migrate.ts) > /tmp/$d 2>&1 & M=$!
  for i in $(seq 200); do [ "$(admin "select count(*) from pg_locks l join pg_database b on b.oid=l.database where b.datname='$d' and mode='AccessExclusiveLock' and granted")" -gt 3 ] && break; sleep .1; done
  sudo iptables -I INPUT -p tcp --dport 2222 -j DROP; sudo iptables -I INPUT -p tcp --sport 2222 -j DROP; sudo ip6tables -I INPUT -p tcp --dport 2222 -j DROP; sudo ip6tables -I INPUT -p tcp --sport 2222 -j DROP
  s=$(date +%s%N); for i in $(seq 90); do [ "$(others $d)" = 0 ] && break; sleep 1; done
  echo "$d: $(others $d) still open after $((($(date +%s%N)-s)/1000000000)) s, $(updates $d) updates"
  timeout 3 psql -h localhost -U daylens -d $d -X -Atc "select 'the older dashboard can read clients: ' || count(*) from clients" || echo "$d: clients is still locked, so the live dashboard would hang"
  kill -9 $T $M 2>/dev/null; pkill -9 -f "scripts/migrate.ts"; wait $T $M 2>/dev/null
  sudo iptables -F INPUT; sudo ip6tables -F INPUT; T=
}
echo; echo "== The line goes silent without closing, as when a Mac loses its network"
silent withsettings "$SAFE"; [ "$(others withsettings)" = 0 ] && [ "$(updates withsettings)" = "$OLDN" ] || fail "the settings didn't end it"
silent without ""
exit $bad
