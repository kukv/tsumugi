#!/usr/bin/env bash
# 実機で確かめる道具(backend/scripts/wsl-check.ts)が通しで動くことを、偽の wsl.exe と wslpath で確かめる。
# 使い方: test-wsl-check.sh <Linux 用の実行ファイル>
set -euo pipefail

work="$(mktemp -d "${TMPDIR:-/tmp}/wsl-check.XXXXXX")"
trap 'rm -rf "$work"' EXIT

mkdir "$work/fake"
cat > "$work/fake/wsl.exe" <<'FAKE'
#!/bin/sh
while [ "$1" != --exec ]; do shift; done
shift
exec "$@"
FAKE
cat > "$work/fake/wslpath" <<'FAKE'
#!/bin/sh
printf '%s\n' "$2"
FAKE
chmod +x "$work"/fake/*

cp "$1" "$work/wsl-check"
cp "$1" "$work/wsl-check-linux-x64"
PATH="$work/fake:$PATH" "$work/wsl-check" --distro fake --minutes 0.1
