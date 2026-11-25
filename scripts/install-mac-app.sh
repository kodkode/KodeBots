#!/bin/zsh
# Build the KodeBots Mac app and put it in /Applications.
# The app is a window onto the KodeBots that already runs on this Mac (scripts/login-item.sh on);
# it holds no data, so replacing or deleting it never touches your Bots.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
DEST="/Applications/KodeBots.app"
ID="app.botclaw.mac"
cd "$ROOT/mac"
xcodegen generate >/dev/null
xcodebuild -project KodeBots.xcodeproj -scheme KodeBots -configuration Release -destination 'generic/platform=macOS' \
  -derivedDataPath build -allowProvisioningUpdates build | grep -E "error:|BUILD" || true
APP="build/Build/Products/Release/KodeBots.app"
[[ -d "$APP" ]] || { echo "The build did not produce the app. Run the xcodebuild line in this script to see why."; exit 1; }
if [[ -e "$DEST" ]]; then
  FOUND="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$DEST/Contents/Info.plist" 2>/dev/null || true)"
  [[ "$FOUND" == "$ID" ]] || { echo "$DEST is a different app ($FOUND). Move it away first; nothing was changed."; exit 1; }
fi
pkill -x KodeBots 2>/dev/null || true
rm -rf "$DEST"
ditto "$APP" "$DEST"
# Otherwise Spotlight and Launchpad list two KodeBots: this one and the copy in the build folder.
rm -rf "$APP"
echo "Installed $DEST. Open KodeBots from Applications, Launchpad or Spotlight."
