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
  # mktemp は /var/... を返すが、attach の出力は /private/var/... になる
  resolved="$(cd "$mount" && pwd -P)"
  attached="$(hdiutil attach "$1" -nobrowse -readonly -mountpoint "$mount")"

  # CI で Resource busy で外せないことがあるので、間をおいてやり直す。外せるかどうかで終了コードは変えない
  detach() {
    local status=$? target attempt
    # ボリュームだけ外れて装置の取り出しに失敗すると、次からはマウント先で指せないので、装置を指す。
    # 装置は、自分の attach だと分かる行(マウント先が自分の作ったもの)からだけ取る
    target="$(awk -F '\t' -v mount="$mount" -v resolved="$resolved" \
      '($NF == mount || $NF == resolved) && match($1, /^\/dev\/disk[0-9]+/) { print substr($1, 1, RLENGTH); exit }' \
      <<<"$attached")" || true
    target="${target:-$mount}"
    for attempt in 1 2 3 4 5; do
      if hdiutil detach "$target" -force >/dev/null; then
        break
      elif [ "$attempt" -lt 5 ]; then
        sleep 3
      else
        echo "警告: ${target} を外せませんでした。手で外すには: hdiutil detach '${target}' -force" >&2
      fi
    done
    rmdir "$mount" || true
    exit "$status"
  }
  trap detach EXIT
  ditto "${mount}/tsumugi.app" "$app"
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
