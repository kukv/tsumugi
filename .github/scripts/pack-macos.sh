#!/bin/bash
# TS 版の macOS のビルドから、配る dmg(tsumugi-<版>-macos-arm64.dmg)を作る。
# 先に mise run build を流しておく。
#
# Electrobun 2.0.8 の展開した形の .app は、中の実行ファイルにリンカの ad-hoc の署名があるだけで、
# バンドルとしての署名(Info.plist と Resources の封)が無い。そのままだと、ブラウザで落とした
# (quarantine の付いた)dmg から入れたとき、macOS が「壊れている」と言って開かせない。
# そこで .app 全体に ad-hoc の署名をかけ直してから dmg を作る。証明書は使わない(コード署名はノンゴールのまま)。
#
# 使い方: pack-macos.sh <版> <出力先のフォルダ>
set -euo pipefail

version="$1"
out_dir="$2"

root="$(cd "$(dirname "$0")/../.." && pwd)"
app="${root}/backend/build/stable-macos-arm64/tsumugi.app"
if [ ! -d "$app" ]; then
  echo "${app} がありません(先に mise run build を流す)" >&2
  exit 1
fi

staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT

# build/ の .app は書き換えず、写しに署名する
ditto "$app" "${staging}/tsumugi-check.app"
codesign --force --deep --sign - "${staging}/tsumugi-check.app"
codesign --verify --deep --strict --verbose=2 "${staging}/tsumugi-check.app"

# 入れる先として、/Applications への別名を並べる
ln -s /Applications "${staging}/Applications"

mkdir -p "$out_dir"
dmg="${out_dir}/tsumugi-${version}-macos-arm64.dmg"
rm -f "$dmg"
# 容量を hdiutil の見積もりに任せると、足りずに「No space left on device」で落ちることがある。
# 中身の大きさに 200MB の余白を足して渡す(空きは圧縮されるので、dmg はほとんど大きくならない)
size_mb=$(( $(du -sAm "$staging" | cut -f1) + 200 ))
hdiutil create -volname tsumugi -srcfolder "$staging" -size "${size_mb}m" -fs HFS+ -format UDZO -ov "$dmg"
echo "created: ${dmg}"
