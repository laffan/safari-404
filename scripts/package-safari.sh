#!/usr/bin/env bash
# Generates the Xcode project that wraps extension/ in a Mac and iPhone/iPad
# app (Safari extensions ship inside an app), with Apple's packager
# (`xcrun safari-web-extension-packager`, formerly
# `safari-web-extension-converter`). Run on a Mac with Xcode installed.
#
#   scripts/package-safari.sh                  # into xcode/
#   BUNDLE_ID=com.you.404 scripts/package-safari.sh
#   scripts/package-safari.sh --macos-only     # extra packager flags pass through
#   scripts/package-safari.sh --force          # regenerate over an existing xcode/
#
# The project refers to the files in extension/ rather than copying them,
# so edits there show up in the next build.
set -euo pipefail
cd "$(dirname "$0")/.."

APP_NAME="${APP_NAME:-404}"
BUNDLE_ID="${BUNDLE_ID:-com.laffan.safari404}"
OUT="${OUT:-xcode}"

if ! command -v xcrun >/dev/null 2>&1; then
  echo "xcrun not found: this needs macOS with Xcode installed." >&2
  exit 1
fi

tool=safari-web-extension-packager
if ! xcrun --find "$tool" >/dev/null 2>&1; then
  tool=safari-web-extension-converter
  if ! xcrun --find "$tool" >/dev/null 2>&1; then
    echo "Neither safari-web-extension-packager nor safari-web-extension-converter was found." >&2
    echo "Install Xcode, then run: sudo xcode-select -s /Applications/Xcode.app" >&2
    exit 1
  fi
fi

exec xcrun "$tool" extension \
  --project-location "$OUT" \
  --app-name "$APP_NAME" \
  --bundle-identifier "$BUNDLE_ID" \
  --swift \
  --no-open \
  --no-prompt \
  "$@"
