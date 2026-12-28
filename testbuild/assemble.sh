#!/bin/bash
# Puts the built app, the built dashboard and a database into one folder with two things to double-click.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; T="$ROOT/testbuild"; OUT="$ROOT/out/Daylens Enterprise TEST"; P="$OUT/parts"
rm -rf "$ROOT/out"; mkdir -p "$P"
ditto "$ROOT/v2/build/enterprise/mac-arm64/Daylens Enterprise TEST.app" "$P/Daylens Enterprise TEST.app"
ditto "$ROOT/v2/web/.next/dashboard" "$P/server"
rm -f "$P/server/Daylens Dashboard.cmd" "$P/server/start.cjs"
cp -R "$ROOT/v2/web/drizzle" "$P/drizzle"
(cd "$ROOT/v2/web" && npx esbuild scripts/test-firm.ts --bundle --platform=node --format=esm --target=node24 --external:pg-native --outfile="$P/test-firm.mjs" --banner:js="import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);")
W="$(mktemp -d)"; cd "$W"
npm pack --silent @embedded-postgres/darwin-arm64@17.12.0-beta.19 >/dev/null; tar xzf ./*.tgz; cd package
[ -f scripts/hydrate-symlinks.js ] && node scripts/hydrate-symlinks.js
cd native; ls bin
find bin -type f ! -name postgres ! -name initdb -delete
rm -rf include share/doc share/man share/locale
mkdir "$P/postgres"; ditto . "$P/postgres"
chmod +x "$P/postgres/bin/"* "$P/server/node"
cp "$T/serve.cjs" "$T/open.sh" "$T/close.sh" "$P/"; chmod +x "$P/"*.sh
for a in Open Close; do
  app="$OUT/$a Daylens TEST.app"
  osacompile -o "$app" "$T/$a.applescript"
  plist="$app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.daylens.enterprise.test.$(echo $a | tr A-Z a-z)" "$plist" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.daylens.enterprise.test.$(echo $a | tr A-Z a-z)" "$plist"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$plist" 2>/dev/null || true
  rm -f "$app/Contents/Resources/Assets.car"; cp "$ROOT/build/icon.icns" "$app/Contents/Resources/applet.icns"
  codesign --force --deep -s - "$app"; codesign --verify --strict "$app"
done
codesign --verify --deep --strict --verbose=2 "$P/Daylens Enterprise TEST.app"
for f in "$P/server/node" "$P/postgres/bin/postgres" "$P/postgres/bin/initdb"; do codesign -v "$f" || codesign --force -s - "$f"; done
defaults read "$P/Daylens Enterprise TEST.app/Contents/Info.plist" CFBundleIdentifier
du -sh "$OUT" "$P"/*
cd "$ROOT/out" && tar czf "$ROOT/daylens-enterprise-test.tar.gz" "Daylens Enterprise TEST" && shasum -a 256 "$ROOT/daylens-enterprise-test.tar.gz"
