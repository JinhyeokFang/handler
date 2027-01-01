#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
DEST="${HANDLER_INSTALL_DEST:-$HOME/Applications/Handler.app}"
NEW=dist/Handler.app
STAMP=$(date +%Y%m%d-%H%M%S)
KEEP=3
SMOKE=1
[ "${1:-}" = "--no-smoke" ] && SMOKE=0

drop_old_apps() {
  local used
  used=$(lsof -n -P -w -d txt -Fn 2>/dev/null | sed -n 's/^n//p' || true)
  [ -n "$used" ] || return 0
  { ls -d "$DEST".prev-* 2>/dev/null || true; } | awk -F'[.]prev-' '{ print $NF "\t" $0 }' | sort -r | cut -f2- | tail -n +$((KEEP + 1)) | while read -r app; do
    if ! grep -qF "$app/" <<<"$used"; then rm -rf "$app"; fi
  done
}

echo "▶ 1/4 Packaging (npm run package)"
LOG=$(mktemp -t handler-package)
if ! npm run -s package >"$LOG" 2>&1; then
  tail -30 "$LOG"
  echo "✗ Packaging failed. Full output: $LOG"
  exit 1
fi
if ! "$NEW/Contents/Resources/bin/handler" --version >/dev/null; then
  echo "✗ The handler command in the packaged app doesn't run, so nothing was replaced"
  exit 1
fi

echo "▶ 2/4 Checking the screens of the packaged app (node scripts/smoke-app.mjs --packaged)"
if [ "$SMOKE" = 0 ]; then
  echo "  Skipped because of --no-smoke"
elif ! node scripts/smoke-app.mjs --packaged; then
  echo "✗ The check failed, so nothing was replaced. See the ✗ lines above. The packaged app is at $NEW"
  exit 1
fi

EXTRA=$(node -p 'try { process.loadEnvFile() } catch {} process.env.HANDLER_EXTRA_PLUGINS ?? ""')
if [ -n "$EXTRA" ] && [ -f "$EXTRA/before-install.sh" ]; then bash "$EXTRA/before-install.sh"; fi

echo "▶ 3/4 Replacing the app (open windows stay open)"
RUNNING=$(pgrep -a -f "^$DEST/Contents/MacOS/Handler( |\$)" | head -1 || true)
mkdir -p "$(dirname "$DEST")"
cp -R "$NEW" "$DEST.new-$STAMP"
xattr -cr "$DEST.new-$STAMP"
KEPT=
if [ -d "$DEST" ]; then
  mv "$DEST" "$DEST.prev-$STAMP"
  KEPT=". The old app was kept with .prev-$STAMP at the end of its name"
fi
mv "$DEST.new-$STAMP" "$DEST"

echo "▶ 4/4 Moving to the new app"
if [ -z "$RUNNING" ]; then
  drop_old_apps
  open "$DEST"
  echo "✓ Installed at $DEST and opened$KEPT"
  exit 0
fi
REPLY=$(HANDLER_APP_BUNDLE="$DEST" "$DEST/Contents/Resources/bin/handler" update --handoff 2>&1) || true
for _ in $(seq 1 25); do kill -0 "$RUNNING" 2>/dev/null || break; sleep 0.2; done
if ! kill -0 "$RUNNING" 2>/dev/null; then
  drop_old_apps
  echo "✓ Open windows moved to the new app$KEPT"
  exit 0
fi
echo "✗ Couldn't move to the new app, so the old one keeps running: $REPLY"
echo "  The new app is at $DEST. You can try again from Handler > Update in the menu"
exit 1
