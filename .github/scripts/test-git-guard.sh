#!/usr/bin/env bash
# backend/scripts の確かめ(省くと git-guard.ts)を、本物の claude と偽の API で流す(GitHub のランナー専用)。使い方: test-git-guard.sh <claude の実行ファイル> [台本]
set -euo pipefail

scripts="$(cd "$(dirname "$0")/../../backend/scripts" && pwd)"
work="$(mktemp -d "$RUNNER_TEMP/git-guard.XXXXXX")"
mkdir "$work/fake" "$work/home"
printf '#!/bin/sh\nprintf "%%s\\n" "$2"\n' >"$work/fake/wslpath"
chmod +x "$work/fake/wslpath"
ln -s "$1" "$work/fake/claude"
bun "$scripts/wsl-check-api.ts" "$work/port" &
trap 'kill "$!"' EXIT
for _ in $(seq 50); do [ -s "$work/port" ] && break; sleep 0.1; done
HOME="$work/home" PATH="$work/fake:$PATH" ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$work/port")" ANTHROPIC_API_KEY=dummy \
  bun "$scripts/${2:-git-guard.ts}"
