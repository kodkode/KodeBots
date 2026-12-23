#!/bin/zsh
# Publish the last git commit as the copy of KodeBots that actually runs.
# The released copy lives in .release/ and uses the real data folder; the working tree is never run.
# Restarting cuts off whatever a Bot is doing, so this stops when one is working. "--now" releases anyway.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
REL="$ROOT/.release"
NEXT="$ROOT/.release-next"
LABEL="com.botclaw.app"
cd "$ROOT"
if [[ -n "$(git status --porcelain)" ]]; then echo "Uncommitted changes: commit first, the release is made from the last commit."; exit 1; fi
NOW="${1:-}"
idle_or_stop() {
  [[ "$NOW" == "--now" ]] && return 0
  local busy
  # No answer means the app is not running, so there is nothing to cut off.
  busy="$(curl -fsS --max-time 5 http://127.0.0.1:8787/api/state 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try { console.log(JSON.parse(s).bots.filter((b) => b.running).map((b) => b.name.trim()).join(", ")); } catch {}
    });' || true)"
  [[ -z "$busy" ]] && return 0
  echo "Not released: $busy is working, and a restart would cut that off."
  echo "Run this again when it has finished, or use: scripts/release.sh --now"
  exit 1
}
idle_or_stop
rm -rf "$NEXT" && mkdir -p "$NEXT"
git archive HEAD | tar -x -C "$NEXT"
(cd "$NEXT" && npm ci --no-audit --no-fund --loglevel=error && npx vite build web --config web/vite.config.ts --logLevel warn)
# The Bots' browser (Chrome for Testing) matching this release's Playwright, where server/browser.ts looks
# for it. A failed download stops here, with the running copy untouched.
(cd "$NEXT" && PLAYWRIGHT_BROWSERS_PATH="$ROOT/data/browsers" node node_modules/playwright-core/cli.js install --no-shell --no-progress chromium)
git rev-parse --short HEAD > "$NEXT/RELEASE"
idle_or_stop   # again: building took a while
rm -rf "$REL.old"; [[ -d "$REL" ]] && mv "$REL" "$REL.old"
mv "$NEXT" "$REL"
if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
  launchctl kickstart -k "gui/$(id -u)/$LABEL"
  echo "Released $(cat "$REL/RELEASE") and restarted KodeBots."
else
  echo "Released $(cat "$REL/RELEASE"). Start it with: scripts/login-item.sh on"
fi
