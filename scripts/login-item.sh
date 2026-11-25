#!/bin/zsh
# Start KodeBots when you log in (and keep it running), or stop doing that.
#   scripts/login-item.sh on | off | status
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
LABEL="com.botclaw.app"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
case "${1:-status}" in
  on)
    [[ -f "$ROOT/.release/server/index.ts" ]] || { echo "No released copy yet. Run scripts/release.sh first."; exit 1; }
    NODE="$(command -v node)"
    mkdir -p "$ROOT/data/logs" "$HOME/Library/LaunchAgents"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>server/index.ts</string></array>
  <key>WorkingDirectory</key><string>$ROOT/.release</string>
  <key>EnvironmentVariables</key><dict>
    <key>BOTCLAW_DATA</key><string>$ROOT/data</string>
    <key>PORT</key><string>8787</string>
    <key>PATH</key><string>$(dirname "$NODE"):/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$ROOT/data/logs/botclaw.log</string>
  <key>StandardErrorPath</key><string>$ROOT/data/logs/botclaw.log</string>
</dict></plist>
PL
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "KodeBots now starts at login and is running at http://localhost:8787" ;;
  off)
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    rm -f "$PLIST"
    echo "KodeBots no longer starts at login, and has been stopped." ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then echo "on (release $(cat "$ROOT/.release/RELEASE" 2>/dev/null || echo unknown))"; else echo "off"; fi ;;
  *) echo "usage: $0 on|off|status"; exit 2 ;;
esac
