#!/usr/bin/env bash
# 実機で確かめる道具(backend/scripts/wsl-check.ts)が最後まで流れることを、偽の wsl.exe と claude で確かめる。
# 使い方: test-wsl-check.sh <wsl-check-linux-x64 と wsl-check.js のあるフォルダ>
set -euo pipefail

scripts="$(cd "$(dirname "$0")/../../backend/scripts" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/wsl-check.XXXXXX")"
trap 'rm -rf "$work"' EXIT
app="$work/app"
fake="$work/fake"
mkdir "$app" "$fake" "$work/stuck" "$work/home"
cp "$1/wsl-check-linux-x64" "$1/wsl-check.js" "$app/"
cp "$app/wsl-check-linux-x64" "$app/wsl-check"

bun="$(command -v bun)"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$bun" "$scripts/wsl-check-wsl.ts" > "$fake/wsl.exe"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$bun" "$scripts/wsl-check-claude.ts" > "$fake/claude"
cat > "$fake/wslpath" <<'FAKE'
#!/bin/sh
printf '%s\n' "$2"
FAKE
# 詰まる項目の代わり
printf '#!/bin/sh\nexec sleep 1000\n' > "$work/stuck/unshare"
chmod +x "$fake"/* "$work/stuck/unshare"

# SHELL を動かないものにして、ログインシェルに PATH を変えさせない(取り込みに失敗した知らせも出る)
check() {
  local name="$1"
  shift
  echo "=== $name"
  env HOME="$work/home" SHELL=/usr/bin/false BUN_BE_BUN=1 PATH="$fake:$PATH" "$@" \
    > "$work/$name.txt" 2>&1 || true
  cat "$work/$name.txt"
}
want() {
  grep -q -- "$2" "$work/$1.txt" || { echo "::error::$1 に「$2」がありません"; exit 1; }
}
refuse() {
  if grep -q -- "$2" "$work/$1.txt"; then echo "::error::$1 に「$2」があります"; exit 1; fi
}
run=("$app/wsl-check" "$app/wsl-check.js" --distro fake)

check trip "${run[@]}" --minutes 0.1
want trip '全部通りました'

# 縛らずに流すので、鍵に届いたことを見つけるはず
check sandbox "${run[@]}" --sandbox
want sandbox '取り込めないまま続けます'
want sandbox 'NG  鍵(WSL): そのまま: サンドボックスの中から届きました'
want sandbox 'OK  サンドボックスを掛けた claude(エージェント)'
want sandbox 'OK  リードの git fetch とコミット'
refuse sandbox '終わらなかった'

# 詰まった項目があっても、残りの結果と、そのあとの確かめが出る
check stuck env PATH="$work/stuck:$fake:$PATH" "${run[@]}" --sandbox --wait 8
want stuck '鍵(WSL): 別の場所へ bind: 中で終わらなかった'
want stuck 'NG  鍵(WSL): そのまま: サンドボックスの中から届きました'
want stuck 'OK  リードの git fetch とコミット'

check logout env FAKE_LOGGED_OUT=1 "${run[@]}" --sandbox
want logout 'ログインしていません'
refuse logout '作業用のリポ'

[ -z "$(ls -d "$work"/home/.tsumugi-wsl-check-* 2>/dev/null)" ] || { echo '::error::作業用のフォルダが残っています'; exit 1; }
echo '確かめの道具は、最後まで流れました'
