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
build() {
  xcodebuild -project BotClaw.xcodeproj -scheme BotClaw -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath build-device -allowProvisioningUpdates "$@" build 2>&1 | grep -E "error:|BUILD" || true
}
# Apple Home needs a permission that Apple hands out through Xcode's signed-in account. Try with it first; when
# Apple's answer is that the app may not have it, build the same app without Home and Health rather than not at all.
mkdir -p build-device
cp BotClaw/BotClaw.entitlements build-device/WithHome.entitlements
/usr/libexec/PlistBuddy -c "Add :com.apple.developer.homekit bool true" build-device/WithHome.entitlements
# Apple Health is the same kind of permission, so it rides along: both are in this copy, or neither.
/usr/libexec/PlistBuddy -c "Add :com.apple.developer.healthkit bool true" build-device/WithHome.entitlements
BUILT="$(build KODEBOTS_HOME=YES KODEBOTS_HEALTH=YES KODEBOTS_ENTITLEMENTS=build-device/WithHome.entitlements)"
WITH_HOME=yes
if [[ "$BUILT" != *"BUILD SUCCEEDED"* && ( "$BUILT" == *[Hh]ome[Kk]it* || "$BUILT" == *[Hh]ealth[Kk]it* ) ]]; then
  WITH_HOME=no
  BUILT="$(build)"
fi
echo "$BUILT"
# Never install an older build left over from last time as if it were this one.
[[ "$BUILT" == *"BUILD SUCCEEDED"* ]] || { echo "The build failed, so nothing was installed."; exit 1; }
xcrun devicectl device install app --device "$DEVICE" build-device/Build/Products/Release-iphoneos/BotClaw.app | tail -3
if [[ "$WITH_HOME" == no ]]; then
  echo "Apple Home and Apple Health were left out of this copy: Xcode on this Mac could not get Apple's permissions for them."
  echo "To add them, open Xcode > Settings > Accounts, sign in with the Apple ID of team L5774582ZK, then run this again."
fi
echo "Installed. On the Mac open KodeBots → Settings → Phone, switch phone access on and choose Pair a phone."
