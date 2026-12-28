#!/bin/bash
# Starts the TEST server if it isn't running, then the app and the dashboard in the browser.
P="$(cd "$(dirname "$0")" && pwd)"
D="$HOME/Library/Application Support/Daylens Enterprise TEST Server"
mkdir -p "$D"
ready() { [ -f "$D/ready" ] && kill -0 "$(cat "$D/pid" 2>/dev/null)" 2>/dev/null && curl -fsS -o /dev/null --max-time 5 http://localhost:4873/sign-in 2>/dev/null; }
if ! ready; then
  rm -f "$D/ready" "$D/failed"
  nohup "$P/server/node" "$P/serve.cjs" >>"$D/log.txt" 2>&1 </dev/null &
  for i in $(seq 1 360); do
    [ -f "$D/ready" ] && break
    [ -f "$D/failed" ] && { cat "$D/failed" >&2; exit 1; }
    sleep 0.5
  done
  [ -f "$D/ready" ] || { echo "Daylens TEST didn’t start within three minutes." >&2; exit 1; }
fi
if [ -n "$DAYLENS_TEST_ARGS" ]; then open "$P/Daylens Enterprise TEST.app" --args $DAYLENS_TEST_ARGS; else open "$P/Daylens Enterprise TEST.app"; fi || { echo "macOS wouldn’t open the app." >&2; exit 1; }
[ -n "$DAYLENS_TEST_NO_BROWSER" ] || open http://localhost:4873/sign-in
