#!/bin/zsh
# Build the KodeBots iPhone app, signed with your Apple Development identity, and install it on a connected iPhone.
# The iPhone must be unlocked, trusted by this Mac, and reachable (cable, or the same Wi-Fi), with Developer Mode on.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$ROOT/ios"
# A just-paired iPhone is listed without the word "physical" for a while; the address pattern below only fits a real device.
DEVICE="$(xcrun devicectl list devices 2>/dev/null | awk '/iPhone/ && !/simulated/ && (/available/ || /connected/) && !/unavailable/ { for (i = 1; i <= NF; i++) if ($i ~ /^[0-9A-F]{8}-[0-9A-F]{16}$/) { print $i; exit } }')"
if [[ -z "$DEVICE" ]]; then
  echo "No reachable iPhone found. Unlock it, connect it by cable (or join the same Wi-Fi), tap Trust if asked, then run this again."
  xcrun devicectl list devices 2>/dev/null | grep -E "iPhone" || true
  exit 1
fi
xcodegen generate >/dev/null
BUILT="$(xcodebuild -project BotClaw.xcodeproj -scheme BotClaw -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath build-device -allowProvisioningUpdates build 2>&1 | grep -E "error:|BUILD" || true)"
echo "$BUILT"
# Never install an older build left over from last time as if it were this one.
[[ "$BUILT" == *"BUILD SUCCEEDED"* ]] || { echo "The build failed, so nothing was installed."; exit 1; }
xcrun devicectl device install app --device "$DEVICE" build-device/Build/Products/Release-iphoneos/BotClaw.app | tail -3
echo "Installed. On the Mac open KodeBots → Settings → Phone, switch phone access on and choose Pair a phone."
