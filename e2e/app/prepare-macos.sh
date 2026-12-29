#!/bin/bash
# macOS の E2E で動かすアプリを e2e/dist/macos/tsumugi.app に、画面を操作する道具を e2e/dist/ax に用意する。
#
# 使い方: prepare-macos.sh [<dmg>]
# - dmg を渡すと、中の .app をそのまま取り出す(CI。配るものと同じ)
# - 渡さなければ、backend/build/ の .app の写しの ID を変える(手元)。WebKit は画面のデータを、ホームの環境変数によらず
#   ~/Library/WebKit/<アプリの ID>/ に書くので、ふだん使うアプリと分けるため。元の .app は書き換えない
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
dist="${here}/../dist"
app="${dist}/macos/tsumugi.app"
rm -rf "${dist}/macos"
mkdir -p "${dist}/macos"

if [ $# -gt 0 ]; then
  mount="$(mktemp -d)"
  hdiutil attach "$1" -nobrowse -readonly -mountpoint "$mount" >/dev/null
  trap 'hdiutil detach "$mount" -force >/dev/null; rmdir "$mount"' EXIT
  ditto "${mount}/tsumugi-check.app" "$app"
else
  built="${here}/../../backend/build/stable-macos-arm64/tsumugi.app"
  if [ ! -d "$built" ]; then
    echo "${built} がありません(先に mise run build を流す)" >&2
    exit 1
  fi
  ditto "$built" "$app"
  id="dev.kukv.tsumugi.e2e"
  plutil -replace CFBundleIdentifier -string "$id" "${app}/Contents/Info.plist"
  plutil -replace identifier -string "$id" "${app}/Contents/Resources/version.json"
  codesign --force --deep --sign - "$app"
fi

swiftc -swift-version 5 -O "${here}/ax.swift" -o "${dist}/ax"
