#!/bin/bash
set -uo pipefail
W=~/up/beta2; I=~/up/next; NEW="$1"; V="${2:-2.0.0-beta.4}"; A="$HOME/Library/Application Support"; DB="$A/Daylens V2/daylens-v2.sqlite"; U=gui/$(id -u)
B="$A/Daylens Backups/$(date +%Y-%m-%d-%H%M)-before-$V"; PL=~/Library/LaunchAgents/app.daylens.keep-open.plist
say() { echo "$(date +%T) $*"; }
main() { pgrep -f '^/Applications/Daylens\.app/Contents/MacOS/Daylens$'; }
service() { pgrep -f '^/Applications/Daylens\.app/Contents/Frameworks/'; }
keepon() { launchctl print $U/app.daylens.keep-open >/dev/null 2>&1 || launchctl bootstrap $U "$PL"; }
stop() { say "STOPPED: $*"; keepon; main >/dev/null || open -g /Applications/Daylens.app; exit 1; }
[ -s $I/rehearsed.txt ] && [ "$(codesign -dv --verbose=4 "$NEW" 2>&1 | grep "^CDHash=")" = "$(cat $I/rehearsed.txt)" ] || { say "not the app that passed the rehearsal"; exit 1; }
codesign --verify --deep --strict "$NEW" || { say "the new app's signature is wrong"; exit 1; }
[ "$(defaults read "$NEW/Contents/Info" CFBundleShortVersionString)" = "$V" ] || { say "wrong version"; exit 1; }
[ "$(df -m / | tail -1 | awk '{print $4}')" -ge 1500 ] || { say "under 1.5 GB free: nothing changed"; exit 1; }
mkdir -m 700 "$B" || exit 1; say "backup folder: $B"
/usr/bin/ditto "$NEW" "$B/incoming.app" && codesign --verify --deep --strict "$B/incoming.app" || { say "copying the new app failed"; exit 1; }
locked() { local r; r=$(ioreg -n Root -d1); grep -q '"CGSSessionScreenIsLocked"=Yes' <<<"$r"; }
idle() { ioreg -c IOHIDSystem | awk '/HIDIdleTime/{print int($NF/1e9);exit}'; }
front() { lsappinfo info -only bundleid "$(lsappinfo front)" 2>/dev/null | sed -nE 's/.*="([^"]+)".*/\1/p' | tail -1; }
quiet=; for i in $(seq 1440); do F=$(front); if [ "$(idle)" -ge 600 ]; then quiet=1; break; fi; [ $i -gt 1 ] || say "he's at the Mac: waiting until he's been away 10 minutes"; sleep 5; done
[ -n "$quiet" ] || { rm -rf "$B"; say "he wasn't away in two hours: nothing changed"; exit 1; }
launchctl bootout $U/app.daylens.keep-open; say "keep-open paused"
osascript -e 'tell application id "com.daylens.desktop" to quit'; for i in $(seq 120); do main >/dev/null || service >/dev/null || break; sleep 0.5; done
{ main || service; } >/dev/null && stop "Daylens didn't quit in a minute, and it isn't forced"
say "Daylens has quit"
$W/counts.sh "$DB" > "$B/counts-before.txt" || stop "counting failed"
for d in "Daylens V2" "Daylens V2 Shell"; do /usr/bin/ditto "$A/$d" "$B/$d" || stop "the backup of $d failed"; done
$W/counts.sh "$B/Daylens V2/daylens-v2.sqlite" > "$B/counts-backup.txt" || stop "counting the backup failed"
cmp "$B/counts-before.txt" "$B/counts-backup.txt" && cmp "$DB" "$B/Daylens V2/daylens-v2.sqlite" && grep -q '^integrity ok$' "$B/counts-backup.txt" || stop "the backup isn't the same as the record"
say "backup checked: integrity ok, same bytes, same counts"
main >/dev/null && stop "something opened Daylens during the backup"
mv /Applications/Daylens.app "$B/Daylens.app" || stop "the old app couldn't be moved"
mv "$B/incoming.app" /Applications/Daylens.app || { mv "$B/Daylens.app" /Applications/Daylens.app; stop "the new app couldn't be put in place"; }
say "new app in place"; open -g /Applications/Daylens.app
( sleep 8; locked || [ -z "$F" ] || [ "$F" = com.daylens.desktop ] || [ "$(front)" != com.daylens.desktop ] || open -b "$F" ) &
for i in $(seq 60); do main >/dev/null && service >/dev/null && break; sleep 0.5; done; sleep 45
if ! { main && service; } >/dev/null; then say "it didn't stay open"; $W/rollback.sh "$B"; exit 1; fi
$W/counts.sh "$DB" > "$B/counts-after.txt"; if ! $W/compare.sh "$B/counts-before.txt" "$B/counts-after.txt"; then $W/rollback.sh "$B"; exit 1; fi
keepon; say "keep-open back on"; say INSTALL-OK
