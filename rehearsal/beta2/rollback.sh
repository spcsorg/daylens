#!/bin/bash
set -uo pipefail
B="${1:?backup folder}"; MODE="${2:-}"; W="$(cd "$(dirname "$0")" && pwd)"; U=gui/$(id -u); T="${ROLL_TEST:-}"
A="${T:+$T/Support}"; A="${A:-$HOME/Library/Application Support}"; APP="${T:+$T/Applications}"; APP="${APP:-/Applications}/Daylens.app"
PL=~/Library/LaunchAgents/app.daylens.keep-open.plist; R="Daylens V2/daylens-v2.sqlite"; t=$(date +%Y%m%d-%H%M%S)
running() { [ -z "$T" ] && pgrep -f '^/Applications/Daylens\.app/Contents/(MacOS/Daylens$|Frameworks/)' >/dev/null; }
opened() { [ -n "$T" ] || { launchctl print $U/app.daylens.keep-open >/dev/null 2>&1 || launchctl bootstrap $U "$PL"; open -g "$APP"; }; }
stop() { echo "ROLLBACK STOPPED: $*"; [ ! -d "$APP" ] || [ ! -d "$A/Daylens V2" ] || opened; exit 1; }
[ -z "$MODE" ] || [ "$MODE" = --data ] || { echo "unknown option $MODE"; exit 1; }
[ -d "$B/Daylens.app" ] && [ -f "$B/$R" ] && [ -d "$B/Daylens V2 Shell" ] || { echo "the backup isn't whole: nothing changed"; exit 1; }
[ -n "$T" ] || { launchctl bootout $U/app.daylens.keep-open 2>/dev/null; osascript -e 'if application id "com.daylens.desktop" is running then tell application id "com.daylens.desktop" to quit' 2>/dev/null; }
for i in $(seq 120); do running || break; sleep 0.5; done
running && stop "Daylens didn't quit in a minute, and it isn't forced. Nothing moved"
"$W/counts.sh" "$B/$R" > "$B/counts-rollback-backup-$t.txt" || stop "the backup's record can't be read. Nothing moved"
grep -q '^integrity ok$' "$B/counts-rollback-backup-$t.txt" || stop "the backup's record is damaged. Nothing moved"
now="$B/counts-rollback-now-$t.txt"; state=healthy; why=
if ! "$W/counts.sh" "$A/$R" > "$now" 2>/dev/null || ! grep -q '^integrity ok$' "$now"; then state=unreadable; why="today's record can't be read"
elif [ "$(grep '^schema ' "$now")" != "$(grep '^schema ' "$B/counts-rollback-backup-$t.txt")" ]; then state=unreadable; why="today's record has a layout the old app doesn't know"
elif ! "$W/compare.sh" "$B/counts-rollback-backup-$t.txt" "$now" > "$B/compare-rollback-$t.txt"; then state=fewer; fi
[ "$MODE" != --data ] || [ $state != healthy ] || stop "today's record is healthy and has everything the backup has. Putting the backup back would hide what was recorded since. Nothing moved"
if [ -d "$APP" ]; then mv "$APP" "$B/replaced-Daylens-$t.app" || stop "the current app couldn't be moved. Nothing changed"; fi
/usr/bin/ditto "$B/Daylens.app" "$APP" || { rm -rf "$APP"; mv "$B/replaced-Daylens-$t.app" "$APP"; stop "the old app couldn't be copied back. The current one is in place again"; }
if [ $state = unreadable ] || { [ $state = fewer ] && [ "$MODE" = --data ]; }; then
  S="$B/record-from-$t"; mkdir -m 700 "$S" || stop "no folder for today's record. It was left alone"
  for d in "Daylens V2" "Daylens V2 Shell"; do /usr/bin/ditto "$B/$d" "$A/.rollback-$t $d" || { rm -rf "$A/.rollback-$t Daylens V2" "$A/.rollback-$t Daylens V2 Shell"; stop "the backup couldn't be copied. Today's record was left alone"; }; done
  for d in "Daylens V2" "Daylens V2 Shell"; do
    if [ -e "$A/$d" ]; then mv "$A/$d" "$S/$d" || stop "today's $d couldn't be moved. It was left alone"; fi
    [ ! -e "$A/$d" ] || stop "$d is still there. Nothing was copied over it"
    mv "$A/.rollback-$t $d" "$A/$d" || { mv "$S/$d" "$A/$d"; stop "the backup's $d couldn't be put in place"; }
  done
  echo "RECORD FROM THE BACKUP: ${why:-today\'s record had lost rows}. Today's is whole in $S, and anything recorded since the backup is only there"
else
  echo "RECORD KEPT: everything recorded since the backup is still in Daylens"
  [ $state != fewer ] || { echo "IT HAS FEWER ROWS THAN THE BACKUP. That can be history he deleted himself, so nothing was put back:"; grep -E 'LOWER|MISSING|FIRST' "$B/compare-rollback-$t.txt"; }
fi
opened; echo ROLLED-BACK
