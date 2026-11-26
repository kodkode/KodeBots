#!/bin/zsh
# Notifications on your iPhone while the KodeBots app is closed, through Apple's push service.
#   scripts/push.sh setup ~/Downloads/AuthKey_XXXXXXXXXX.p8   one time: put your push key where KodeBots reads it
#   scripts/push.sh status                                     is a key in place
#   scripts/push.sh remove                                     take the key away again; phones are no longer notified
#
# The key is made in your Apple Developer account (Certificates, IDs & Profiles, Keys) with "Apple Push
# Notifications service" ticked. Best limited to this one app ("Topic Specific") and to "Sandbox", which is the
# service that reaches an app installed straight from this Mac. Apple lets you download it once.
# It is moved into data/push/, readable by you only, and is never sent to a phone or put in git.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
DIR="$ROOT/data/push"
setting() { sed -nE "s/^[[:space:]]*$1:[[:space:]]*\"?([^\"[:space:]]+)\"?.*/\1/p" "$ROOT/ios/project.yml" | head -1; }

case "${1:-status}" in
  setup)
    FILE="${2:-}"
    [[ -f "$FILE" ]] || { echo "usage: $0 setup ~/Downloads/AuthKey_XXXXXXXXXX.p8"; exit 2; }
    # Apple names the file after the key: AuthKey_<its ten-character ID>.p8. Renamed files need the ID given.
    ID="${3:-}"; [[ -n "$ID" ]] || ID="$(basename "$FILE" | sed -nE 's/^AuthKey_([A-Z0-9]{10})\.p8$/\1/p')"
    [[ "$ID" =~ '^[A-Z0-9]{10}$' ]] || { echo "The key's ID could not be read from the file name. Give it: $0 setup <file> <KEY ID>"; exit 2; }
    grep -q "BEGIN PRIVATE KEY" "$FILE" || { echo "That file is not a key from Apple."; exit 1; }
    TEAM="$(setting DEVELOPMENT_TEAM)"; TOPIC="$(setting PRODUCT_BUNDLE_IDENTIFIER)"
    [[ -n "$TEAM" && -n "$TOPIC" ]] || { echo "The team or the app's name could not be read from ios/project.yml."; exit 1; }
    mkdir -p "$DIR" && chmod 700 "$DIR"
    mv "$FILE" "$DIR/key.p8" && chmod 600 "$DIR/key.p8"
    print -r -- "{ \"keyId\": \"$ID\", \"teamId\": \"$TEAM\", \"topic\": \"$TOPIC\", \"sandbox\": true }" > "$DIR/config.json"
    chmod 600 "$DIR/config.json"
    echo "Push key $ID is in place for $TOPIC. KodeBots picks it up by itself; on the iPhone, switch Notifications on in the app's Settings." ;;
  status)
    if [[ -f "$DIR/key.p8" && -f "$DIR/config.json" ]]; then echo "set up ($(sed -nE 's/.*"keyId": "([A-Z0-9]+)".*/key \1/p' "$DIR/config.json"))"; else echo "not set up"; fi ;;
  remove)
    rm -f "$DIR/key.p8" "$DIR/config.json"
    echo "Removed from this Mac. To make the key useless everywhere, also revoke it in your Apple Developer account, under Keys." ;;
  *) echo "usage: $0 setup <AuthKey file> | status | remove"; exit 2 ;;
esac
