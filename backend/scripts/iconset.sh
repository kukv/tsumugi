#!/bin/sh
# build/appicon.png(1024px)から、macOS のアイコンの元になる backend/icon.iconset の 10 枚を作り直す。
# 絵を変えたら backend/ で `sh scripts/iconset.sh` を流し、できた icon.iconset をコミットする。
set -eu

cd "$(dirname "$0")/.."
src=../build/appicon.png
out=icon.iconset

rm -rf "$out"
mkdir "$out"
for size in 16 32 128 256 512; do
	sips -z "$size" "$size" "$src" --out "$out/icon_${size}x${size}.png" >/dev/null
	double=$((size * 2))
	sips -z "$double" "$double" "$src" --out "$out/icon_${size}x${size}@2x.png" >/dev/null
done
