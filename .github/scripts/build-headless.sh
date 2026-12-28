#!/usr/bin/env bash
# 画面なしの tsumugi(WSL の中で動かす Linux x64 の実行ファイル)を作る。
# 使い方: build-headless.sh <入口の .ts> <出力>
# Bun と依存を 1 つにまとめるので、動かす側に Bun は要らない。どの OS でも作れる。
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "使い方: $0 <入口の .ts> <出力>" >&2
  exit 1
fi

bun build --compile --target=bun-linux-x64 "$1" --outfile "$2"
