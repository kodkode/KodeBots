#!/bin/zsh
# Reach KodeBots from away, through a Cloudflare tunnel of its own.
#   scripts/tunnel.sh setup bots.your-domain.com   one time: sign in, make the tunnel, point the address at it, start it
#   scripts/tunnel.sh on | off | status            start the tunnel at login and keep it running, or stop doing that
#   scripts/tunnel.sh remove                       stop it and delete the tunnel
#
# Everything this makes lives in data/tunnel/, apart from one DNS record on your domain. It never reads or
# changes ~/.cloudflared or /etc/cloudflared, so other tunnels on this Mac are left alone.
# The tunnel only carries requests to KodeBots' phone door (see server/mobile.ts): a phone still needs the
# key it got when it was paired at home, and "Reachable from away" in Settings, Phone switches it off.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
DIR="$ROOT/data/tunnel"
CERT="$DIR/cert.pem"            # the Cloudflare sign-in for your domain; needed to set up and remove, not to run
CRED="$DIR/credentials.json"    # the tunnel's own key
CONF="$DIR/config.yml"
NONE="$DIR/none.yml"            # an empty config, for the steps that come before the real one exists
NAME="kodebots"
APP_PORT=8787
DOOR_PORT=$((APP_PORT + 11))    # REMOTE_PORT in server/mobile.ts
READY_PORT=$((APP_PORT + 12))
LABEL="com.botclaw.tunnel"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

CF="$(command -v cloudflared || true)"
[[ -n "$CF" ]] || { echo "cloudflared is not installed. Install it with: brew install cloudflared"; exit 1; }
# Always with this folder's own sign-in and an explicit config. Left to itself cloudflared goes looking for
# one, in your home folder and in /etc/cloudflared, and would pick up another tunnel's settings.
cf() { "$CF" tunnel --origincert "$CERT" --config "$1" "${@:2}"; }
host() { [[ -f "$DIR/hostname" ]] && cat "$DIR/hostname" || true; }
# Tell the running app to look again (it opens or closes its side of the door). Fine if the app is not running.
nudge() { curl -s -m 5 -o /dev/null -X PUT "http://localhost:$APP_PORT/api/phone" -H "Origin: http://localhost:$APP_PORT" -H "content-type: application/json" -d "{\"remote\":$1}" || true; }

signin() {
  mkdir -p "$DIR" && chmod 700 "$DIR"
  # cloudflared saves the sign-in under $HOME/.cloudflared, so it is given this folder as its home.
  [[ -f "$DIR/.cloudflared/cert.pem" ]] && mv "$DIR/.cloudflared/cert.pem" "$CERT"
  if [[ ! -f "$CERT" ]]; then
    echo "A Cloudflare page opens in your browser. Choose the domain and click Authorize."
    HOME="$DIR" "$CF" tunnel login
    mv "$DIR/.cloudflared/cert.pem" "$CERT"
  fi
  chmod 600 "$CERT"; rmdir "$DIR/.cloudflared" 2>/dev/null || true
  print -r -- "{}" > "$NONE"
}

start() {
  [[ -f "$CONF" && -f "$CRED" ]] || { echo "No tunnel yet. Run: scripts/tunnel.sh setup bots.your-domain.com"; exit 1; }
  mkdir -p "$ROOT/data/logs" "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$CF</string><string>tunnel</string><string>--no-autoupdate</string>
    <string>--config</string><string>$CONF</string>
    <string>--metrics</string><string>127.0.0.1:$READY_PORT</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$ROOT/data/logs/tunnel.log</string>
  <key>StandardErrorPath</key><string>$ROOT/data/logs/tunnel.log</string>
</dict></plist>
PL
  launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  nudge true
  echo "The tunnel now starts at login and is running: https://$(host)"
}

stop() {
  launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
  rm -f "$PLIST"
}

case "${1:-status}" in
  setup)
    HOST="${2:-}"; HOST="${HOST:l}"
    [[ "$HOST" =~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' ]] || { echo "usage: $0 setup bots.your-domain.com"; exit 2; }
    if [[ -f "$CONF" ]]; then echo "Already set up for $(host). To change the address: scripts/tunnel.sh remove, then setup again."; exit 1; fi
    if [[ -n "$(dig +short "$HOST" @1.1.1.1 2>/dev/null)" ]]; then echo "$HOST already points somewhere. Choose a name that is not in use."; exit 1; fi
    signin
    cf "$NONE" create --credentials-file "$CRED" "$NAME"
    chmod 600 "$CRED"
    ID="$(sed -nE 's/.*"TunnelID":"([0-9a-f-]+)".*/\1/p' "$CRED")"
    [[ -n "$ID" ]] || { echo "The tunnel was made, but its key file could not be read: $CRED"; exit 1; }
    cat > "$CONF" <<CF
# Made by scripts/tunnel.sh. One address, handed to KodeBots' phone door on this Mac; everything else is refused.
tunnel: $ID
credentials-file: $CRED
ingress:
  - hostname: $HOST
    service: http://127.0.0.1:$DOOR_PORT
  - service: http_status:404
CF
    # The DNS record. Without "overwrite", so an address that is already in use is never taken over.
    OUT="$(cf "$CONF" route dns "$ID" "$HOST" 2>&1)" || { echo "$OUT"; echo "The address could not be pointed at the tunnel. Fix that, or run: scripts/tunnel.sh remove"; exit 1; }
    echo "$OUT"
    # The sign-in covers one domain. Asked for a name on another, cloudflared quietly makes "name.other.the-domain".
    if ! print -r -- "$OUT" | grep -q -F -- "$HOST "; then
      echo "That record is not $HOST: the Cloudflare sign-in is for a different domain. Delete the record it made in the Cloudflare dashboard, run scripts/tunnel.sh remove, delete $CERT, and set up again choosing the right domain."
      exit 1
    fi
    print -r -- "$HOST" > "$DIR/hostname"
    start ;;
  on) start ;;
  off)
    stop; nudge false
    echo "The tunnel is stopped and no longer starts at login. Phones reach KodeBots at home only." ;;
  status)
    if [[ ! -f "$CONF" ]]; then echo "not set up"
    elif ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then echo "off ($(host))"
    elif curl -s -m 3 -o /dev/null -f "http://127.0.0.1:$READY_PORT/ready"; then echo "on, connected ($(host))"
    else echo "on, not connected yet ($(host)). See data/logs/tunnel.log"; fi ;;
  remove)
    stop; nudge false
    if [[ -f "$CRED" ]]; then
      ID="$(sed -nE 's/.*"TunnelID":"([0-9a-f-]+)".*/\1/p' "$CRED")"
      print -r -- "{}" > "$NONE"
      cf "$NONE" delete -f "$ID" || echo "The tunnel could not be deleted at Cloudflare. Delete \"$NAME\" in the dashboard: Zero Trust, Networks, Tunnels."
    fi
    WAS="$(host)"
    rm -f "$CONF" "$CRED" "$NONE" "$DIR/hostname"
    echo "Removed. One thing is left for you: delete the DNS record${WAS:+ for $WAS} in the Cloudflare dashboard." ;;
  *) echo "usage: $0 setup <address> | on | off | status | remove"; exit 2 ;;
esac
