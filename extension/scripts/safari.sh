#!/bin/bash
# Packages the Chrome build (dist/chrome) as the Safari app: Xcode's converter makes a throwaway project in
# dist/safari, xcodebuild builds it, and the app is zipped to dist/zips/thingport-grab-safari.zip.
# Run from extension/ after `npm run build:chrome` (`npm run zip:safari` does both). macOS with Xcode only.
#
# Unsigned by default (signed ad hoc): Safari then needs Settings -> Developer -> Allow unsigned extensions.
# Signing with a Developer ID, from the environment (CONTRIBUTING.md, "Safari app signing"):
#   SAFARI_SIGN_TEAM_ID    10-character Apple team id; signs with that team's "Developer ID Application"
#                          certificate from the keychain search list
#   SAFARI_SIGN_IDENTITY   certificate name or SHA-1, if not the default "Developer ID Application"
# Notarizing (only when signing), either:
#   SAFARI_NOTARY_PROFILE  a keychain profile from `xcrun notarytool store-credentials` (local builds)
#   SAFARI_NOTARY_KEY_PATH, SAFARI_NOTARY_KEY_ID, SAFARI_NOTARY_ISSUER
#                          an App Store Connect API key: .p8 path, key id, issuer id (CI)
set -euo pipefail

app_name="Thingport Grab"
bundle_id="net.thingport.ThingportGrab" # the extension is $bundle_id.Extension
# The first macOS that runs Safari 18, the first whose cookies API returns the HttpOnly cookies Grab needs.
macos_min=14.0

[ -f dist/chrome/manifest.json ] || {
  echo "safari.sh: no dist/chrome; run npm run build:chrome first" >&2
  exit 1
}
version=$(node -p 'require("./dist/chrome/manifest.json").version')
project_dir=dist/safari
derived=dist/safari-build
app="$derived/Build/Products/Release/$app_name.app"
zip=dist/zips/thingport-grab-safari.zip

rm -rf "$project_dir" "$derived" "$zip"
# --copy-resources: the project gets its own copy of the build, so it doesn't depend on where dist/chrome is.
# The converter warns that Safari has no downloads API; Grab does without it.
xcrun safari-web-extension-converter dist/chrome --project-location "$project_dir" --app-name "$app_name" \
  --bundle-identifier "$bundle_id" --macos-only --swift --copy-resources --no-open --no-prompt --force
project=$(find "$project_dir" -maxdepth 2 -name '*.xcodeproj' | head -n1)

# The converter gives the extension $bundle_id.Extension but derives the app's id from its name
# (net.thingport.Thingport-Grab), which Xcode rejects: an embedded extension's id must start with the app's.
# Set the app's back to $bundle_id, in either project format (project.pbxproj or Xcode 27's project.xcproj).
project_files=()
for f in "$project"/project.pbxproj "$project"/project.xcproj; do
  [ -f "$f" ] && project_files+=("$f")
done
APP_ID="$bundle_id" perl -pi -e 's/(PRODUCT_BUNDLE_IDENTIFIER"?\s*[:=]\s*"?)([A-Za-z0-9.-]+)/my ($k, $v) = ($1, $2); $k . ($v =~ m{\.Extension$} ? $v : $ENV{APP_ID})/e' "${project_files[@]}"
ids=$(grep -ho 'PRODUCT_BUNDLE_IDENTIFIER"*[ :=]*"*[A-Za-z0-9.-]*' "${project_files[@]}" | sed -E 's/.*[ :="]+//' | sort -u | tr '\n' ' ')
if [ "$ids" != "$bundle_id $bundle_id.Extension " ]; then
  echo "safari.sh: unexpected bundle ids in the converted project: $ids" >&2
  exit 1
fi

# Xcode always signs ad hoc; the app is then signed again below, the extension first. That drops get-task-allow,
# which Xcode adds to every build it signs to run locally and which notarization rejects, and keeps the sandbox
# entitlements Xcode made from the project (turning off its base entitlements would drop those too).
xcodebuild -project "$project" -scheme "$app_name" -configuration Release -derivedDataPath "$derived" \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= ENABLE_HARDENED_RUNTIME=YES \
  MACOSX_DEPLOYMENT_TARGET="$macos_min" MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$version" clean build

identity=-
timestamp=--timestamp=none
if [ -n "${SAFARI_SIGN_TEAM_ID:-}" ]; then
  if ! printf '%s' "$SAFARI_SIGN_TEAM_ID" | grep -Eq '^[A-Z0-9]{10}$'; then
    echo "safari.sh: SAFARI_SIGN_TEAM_ID must be a 10-character Apple team id" >&2
    exit 1
  fi
  # Developer ID needs no provisioning profile for these entitlements (sandbox, outgoing network, user-selected
  # files). Notarization needs the hardened runtime and a secure timestamp.
  identity=${SAFARI_SIGN_IDENTITY:-$(security find-identity -v -p codesigning \
    | grep "Developer ID Application: .*($SAFARI_SIGN_TEAM_ID)" | head -n1 | awk '{print $2}')}
  if [ -z "$identity" ]; then
    echo "safari.sh: no valid Developer ID Application certificate for team $SAFARI_SIGN_TEAM_ID in the keychains" >&2
    exit 1
  fi
  timestamp=--timestamp
fi
for target in "$app/Contents/PlugIns/"*.appex "$app"; do
  entitlements=$(mktemp)
  codesign -d --entitlements - --xml "$target" > "$entitlements" 2> /dev/null
  /usr/libexec/PlistBuddy -c "Delete :com.apple.security.get-task-allow" "$entitlements" > /dev/null 2>&1 || true
  codesign --force --sign "$identity" --options runtime "$timestamp" --entitlements "$entitlements" "$target"
  rm -f "$entitlements"
done
codesign --verify --deep --strict "$app"
codesign -dvv "$app" 2>&1 | grep -E '^(Authority|TeamIdentifier|Signature)=' || true

mkdir -p dist/zips
if [ -n "${SAFARI_SIGN_TEAM_ID:-}" ] && { [ -n "${SAFARI_NOTARY_PROFILE:-}" ] || [ -n "${SAFARI_NOTARY_KEY_PATH:-}" ]; }; then
  if [ -n "${SAFARI_NOTARY_PROFILE:-}" ]; then
    auth=(--keychain-profile "$SAFARI_NOTARY_PROFILE")
  else
    auth=(--key "$SAFARI_NOTARY_KEY_PATH"
      --key-id "${SAFARI_NOTARY_KEY_ID:?SAFARI_NOTARY_KEY_ID is needed with SAFARI_NOTARY_KEY_PATH}"
      --issuer "${SAFARI_NOTARY_ISSUER:?SAFARI_NOTARY_ISSUER is needed with SAFARI_NOTARY_KEY_PATH}")
  fi
  ditto -c -k --keepParent "$app" "$zip"
  result=$(xcrun notarytool submit "$zip" "${auth[@]}" --wait --timeout 30m --output-format json)
  rm -f "$zip"
  status=$(printf '%s' "$result" | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{const r=JSON.parse(s);console.log(`${r.status} ${r.id}`)})')
  echo "notarization: $status"
  if [ "${status%% *}" != "Accepted" ]; then
    xcrun notarytool log "${status#* }" "${auth[@]}" >&2 || true
    echo "safari.sh: notarization was not accepted" >&2
    exit 1
  fi
  xcrun stapler staple "$app"
  spctl --assess --type execute --verbose=2 "$app"
elif [ -n "${SAFARI_SIGN_TEAM_ID:-}" ]; then
  echo "safari.sh: signed but not notarized: Gatekeeper blocks a downloaded copy" >&2
fi
ditto -c -k --keepParent "$app" "$zip"
echo "safari.sh: $zip ($(if [ -n "${SAFARI_SIGN_TEAM_ID:-}" ]; then echo "Developer ID"; else echo "unsigned"; fi))"
