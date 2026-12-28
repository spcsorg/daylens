#!/bin/bash
# Updates and rolls back the real app on an invented record. For a throwaway GitHub Mac only.
set -uo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on GitHub"; exit 1; }
U="$HOME/up"; W="$U/beta2"; I="$U/next"; A="$HOME/Library/Application Support"; DB="$A/Daylens V2/daylens-v2.sqlite"; OUT="$GITHUB_WORKSPACE/out"; NEW="$1"; V="$2"; mkdir -p "$OUT" "$A/Daylens Backups"
fail=0; ok() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1: got '$2', wanted '$3'"; fail=1; fi; }
yes() { if eval "$2"; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
q() { sqlite3 -readonly -cmd ".timeout 8000" "$DB" "$1"; }
ver() { codesign -dv --verbose=4 "${1:-/Applications/Daylens.app}" 2>&1 | sed -n "s/^CDHash=//p"; }
OLD=$(ver); NEXT=$(ver "$NEW"); echo "beta 3 $OLD, candidate $NEXT"
[ -n "$OLD" ] && [ -n "$NEXT" ] && [ "$OLD" != "$NEXT" ] || exit 1
pids() { pgrep -f '^/Applications/Daylens\.app/Contents/' | sort | tr '\n' ' '; }
mainpid() { pgrep -f '^/Applications/Daylens\.app/Contents/MacOS/Daylens$'; }
now() { python3 -c 'import time;print(int(time.time()*1000))'; }
shot() { screencapture -x "$OUT/$1.png" 2>/dev/null; }
busy() { for a in TextEdit Calculator Finder; do open -a $a; sleep 6; done; }
since() { q "SELECT count(*) FROM observations WHERE recorded_wall_ms>=$1 AND source<>'demo'"; }
# Waits for rows the running recorder wrote after a moment.
records() { local t=$1; for i in 1 2 3 4 5 6; do busy; n=$(since $t); [ "${n:-0}" -gt 0 ] && break; done; echo "  $n rows recorded"; [ "${n:-0}" -gt 0 ]; }
# Every row there before, word for word. Open intervals may still grow, so only their finished ones count.
LIVE="'last_seen_wall_ms','repeat_count','possibly_stale_since_wall_ms'"
cols() { q "SELECT group_concat('\"'||name||'\"') FROM pragma_table_info('observations') WHERE name NOT IN ($LIVE)"; }
# Against the backup, taken with Daylens closed: rows gone or changed, then rows whose last seen or repeats went down.
against() { local u; u="file:$(printf %s "$1/Daylens V2/daylens-v2.sqlite" | sed 's/ /%20/g')?immutable=1"; sqlite3 -readonly -cmd ".timeout 8000" "file:$(printf %s "$DB" | sed 's/ /%20/g')?mode=ro" "ATTACH '$u' AS b; SELECT (SELECT count(*) FROM b.observations)||' rows in the backup, '||(SELECT count(*) FROM (SELECT $(cols) FROM b.observations EXCEPT SELECT $(cols) FROM main.observations))||' lost or changed, '||(SELECT count(*) FROM b.observations o JOIN main.observations n USING(id) WHERE n.last_seen_wall_ms<o.last_seen_wall_ms OR n.repeat_count<o.repeat_count)||' went back'; SELECT 'moved: id '||id||' '||n.kind||' seen +'||(n.last_seen_wall_ms-o.last_seen_wall_ms)||' ms, repeats +'||(n.repeat_count-o.repeat_count) FROM b.observations o JOIN main.observations n USING(id) WHERE n.last_seen_wall_ms IS NOT o.last_seen_wall_ms OR n.repeat_count IS NOT o.repeat_count LIMIT 5;"; }
whole() { local r; r=$(against "$1"); echo "$r" | sed 's/^/  /'; yes "nothing in the backup is lost, changed or set back" "grep -q ' 0 lost or changed, 0 went back' <<<\"\$r\""; }
sums() { sqlite3 -readonly "$DB" "SELECT $(cols) FROM observations WHERE id<=$1" | shasum | cut -c1-16; sqlite3 -readonly "$DB" "SELECT * FROM intervals WHERE end_wall_ms<$2" | shasum | cut -c1-16; }
heart() { q "SELECT strftime('%s','now')-last_heartbeat_wall_ms/1000 FROM capture_runs ORDER BY id DESC LIMIT 1"; }
# Paused: using other apps adds no row about any of them.
still() { local t=$(now) n; busy; n=$(q "SELECT count(*) FROM observations WHERE recorded_wall_ms>=$t AND source<>'demo' AND app_id IS NOT NULL"); ok "still paused $1, nothing recorded" "$n" 0; }
saved() {
  local app=/Applications/Daylens.app
  launchctl bootout "gui/$(id -u)/app.daylens.keep-open" 2>/dev/null || true
  osascript -e 'tell application id "com.daylens.desktop" to quit' || exit 1
  for i in $(seq 60); do mainpid >/dev/null || break; sleep 1; done
  mainpid >/dev/null && exit 1
  open -a "$app" --args --remote-debugging-port=9333 || exit 1
  sleep 15
  (cd old/v2 && node saved.mjs "$1") || fail=1
  osascript -e 'tell application id "com.daylens.desktop" to quit' || exit 1
  for i in $(seq 60); do pgrep -f '^/Applications/Daylens\.app/Contents/MacOS/Daylens' >/dev/null || break; sleep 1; done
  open -g "$app"; sleep 15
  launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/app.daylens.keep-open.plist" || exit 1
  mainpid >/dev/null || exit 1
}

echo "== beta 3 on the invented record"
open -g /Applications/Daylens.app; for i in $(seq 60); do mainpid >/dev/null && break; sleep 1; done; sleep 20
yes "beta 3 opened" 'mainpid >/dev/null'; ok "beta 3 is in place" "$(ver)" "$OLD"
t=$(now); yes "beta 3 records" "records $((t-20000))"; shot 1-beta3
saved before
M=$(q 'SELECT max(id) FROM observations'); T0=$(( $(now) - 3600000 )); S0=$(sums $M $T0 | tr '\n' ' '); echo "  rows $M, checks $S0"; P0=$(mainpid)
[ $fail = 0 ] || { echo "STOPPED before the update"; pids; ls "$A"; exit 1; }

echo "== update"
codesign -dv --verbose=4 "$NEW" 2>&1 | grep '^CDHash=' > "$I/rehearsed.txt"
osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1
"$I/install.sh" "$NEW" "$V" 2>&1 | tee "$OUT/install.log"; ok "install finished" "$(grep -c 'INSTALL-OK$' "$OUT/install.log")" 1
ok "the candidate is in place" "$(ver)" "$NEXT"; P1=$(mainpid); yes "it really closed and opened again" '[ -n "$P1" ] && [ "$P1" != "$P0" ]'
ok "every earlier row unchanged" "$(sums $M $T0 | tr '\n' ' ')" "$S0"
still "after the update"
saved updated
t1=$(now); yes "the new app records" "records $t1"; yes "recorder alive" '[ "$(heart)" -le 60 ]'; shot 2-new
B=$(ls -d "$A/Daylens Backups/"*"before-$V" | tail -1)
whole "$B"
[ $fail = 0 ] || { echo "STOPPED before the rollback"; exit 1; }

echo "== rollback"
saved pause
M2=$(q "SELECT max(id) FROM observations"); T2=$(( $(now) - 30000 )); S2=$(sums $M2 $t1 | tr '\n' ' '); N1=$(since $t1)
"$W/rollback.sh" "$B" 2>&1 | tee "$OUT/rollback.log"; ok "rollback finished" "$(grep -c '^ROLLED-BACK$' "$OUT/rollback.log")" 1; ok "it kept the record" "$(grep -c '^RECORD KEPT' "$OUT/rollback.log")" 1
for i in $(seq 60); do mainpid >/dev/null && break; sleep 1; done; sleep 20
ok "beta 3 is in place" "$(ver)" "$OLD"; P2=$(mainpid); yes "it really closed and opened again" '[ -n "$P2" ] && [ "$P2" != "$P1" ]'
yes "what the new app recorded is still in Daylens" "[ $N1 -gt 0 ] && [ \"$(since $t1)\" -ge $N1 ]"; ok "every row up to the rollback unchanged" "$(sums $M2 $t1 | tr '\n' ' ')" "$S2"
still "after going back"
saved restored
t3=$(now); yes "beta 3 records again" "records $t3"; yes "recorder alive" '[ "$(heart)" -le 60 ]'; whole "$B"; ok integrity "$(q 'PRAGMA integrity_check' | head -1)" ok; shot 3-back

echo "== a new app that doesn't stay open"
rm -rf "$U/broken.app"; ditto "$NEW" "$U/broken.app"; echo 'int main(){return 1;}' | clang -x c - -o "$U/broken.app/Contents/MacOS/Daylens"; codesign --force --sign - "$U/broken.app" 2>&1 | tail -1
codesign -dv --verbose=4 "$U/broken.app" 2>&1 | grep '^CDHash=' > "$I/rehearsed.txt"; t4=$(now); M4=$(q 'SELECT max(id) FROM observations'); S4=$(sums $M4 $t3 | tr '\n' ' '); P3=$(mainpid)
osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1; sleep 30
"$I/install.sh" "$U/broken.app" "$V" 2>&1 | tee "$OUT/broken.log"; ok "noticed" "$(grep -c "didn't stay open" "$OUT/broken.log")" 1; ok "rolled back by itself" "$(grep -c '^ROLLED-BACK$' "$OUT/broken.log")" 1; ok "kept the record" "$(grep -c '^RECORD KEPT' "$OUT/broken.log")" 1
for i in $(seq 60); do mainpid >/dev/null && break; sleep 1; done; sleep 20
ok "beta 3 is in place" "$(ver)" "$OLD"; yes "beta 3 open again" 'mainpid >/dev/null'; ok "every row unchanged" "$(sums $M4 $t3 | tr '\n' ' ')" "$S4"; whole "$(ls -d "$A/Daylens Backups/"*"before-$V" | tail -1)"; t5=$(now); yes "beta 3 records again" "records $t5"; shot 4-after-broken
yes "keep-open is back on" 'launchctl print gui/$(id -u)/app.daylens.keep-open >/dev/null 2>&1'
saved automatic
[ $fail = 0 ] && echo UPDATE-REHEARSAL-OK || { echo UPDATE-REHEARSAL-FAILED; exit 1; }
