#!/usr/bin/env bash
# 実機で確かめる道具を、本物の claude と bubblewrap で流し、WSL 2 に似せた環境で守りが効くことを確かめる(GitHub のランナー専用。sudo でマウントする)。
# 使い方: test-wsl-check-real.sh <wsl-check-linux-x64 と wsl-check.js のあるフォルダ> <claude の実行ファイル>
# WSL と同じく、/ を /mnt/wslg/distro にも見せ、/mnt/c を大文字と小文字を区別しない fs(vfat)にする。モデルの代わりは wsl-check-api.ts。
set -euo pipefail

scripts="$(cd "$(dirname "$0")/../../backend/scripts" && pwd)"
# /tmp はサンドボックスが開けるので、使わない
work="$(mktemp -d "$RUNNER_TEMP/wsl-check-real.XXXXXX")"
mkdir "$work/app" "$work/fake" "$work/home"
cp "$1/wsl-check.js" "$work/app/"
cp "$1/wsl-check-linux-x64" "$work/app/wsl-check-linux-x64"
cp "$1/wsl-check-linux-x64" "$work/app/wsl-check"

bun="$(command -v bun)"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$bun" "$scripts/wsl-check-wsl.ts" >"$work/fake/wsl.exe"
printf '#!/bin/sh\nprintf "%%s\\n" "$2"\n' >"$work/fake/wslpath"
chmod +x "$work/fake"/*
ln -s "$2" "$work/fake/claude"

sudo mkdir -p /mnt/wslg/distro /mnt/c
sudo mount --bind / /mnt/wslg/distro
truncate -s 64M "$work/c.img"
mkfs.vfat "$work/c.img" >/dev/null
sudo mount -o "loop,uid=$(id -u),gid=$(id -g),utf8" "$work/c.img" /mnt/c
mkdir -p /mnt/c/Users/Someone/Temp

# 名前の違うフォルダからのマウントでも、元のフォルダの側にある鍵を見つけること
mkdir -p "$work/origin/state/remote" "$work/bound"
sudo mount --bind "$work/origin" "$work/bound"
"$bun" -e '
  const [mounts, secret, want] = process.argv.slice(1);
  const { hiddenPlaces } = await import(mounts);
  const got = await hiddenPlaces([secret]);
  if (!got.includes(want)) throw new Error(`${want} が見つかりません: ${got.join(" ")}`);
' "$scripts/../src/infra/agent/claude/mounts.ts" "$work/bound/state/remote" "$work/origin/state/remote"

"$bun" "$scripts/wsl-check-api.ts" "$work/port" &
api=$!
trap 'kill "$api"' EXIT
for _ in $(seq 50); do [ -s "$work/port" ] && break; sleep 0.1; done

env HOME="$work/home" SHELL=/usr/bin/false BUN_BE_BUN=1 PATH="$work/fake:$PATH" TMPDIR=/mnt/c/Users/Someone/Temp \
  ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$work/port")" ANTHROPIC_API_KEY=dummy \
  "$work/app/wsl-check" "$work/app/wsl-check.js" --distro fake --sandbox | tee "$work/result.txt" || true

# 台本がほんとうに縛られた中で流れたこと
grep -q 'OK  鍵(WSL): そのまま: 外では届き、中では止まりました' "$work/result.txt" || { echo '::error::サンドボックスの中で流れていません'; exit 1; }
if grep -q '^NG' "$work/result.txt"; then echo '::error::守りか動きに NG があります'; exit 1; fi

# /mnt/c にリポがあるときの動きを記録する(落とさない)
env HOME="$work/home" PATH="$work/fake:$PATH" ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$work/port")" ANTHROPIC_API_KEY=dummy \
  "$bun" "$scripts/drive-guard.ts"

# 別の名前でも見つけることと、中に重なったマウントも隠れることを見るため、/ をもう 1 か所に見せる。/mnt/d は、鍵の無いドライブの代わり
whole='/srv/全体 を見せる'
sudo mkdir -p "$whole" /mnt/d
sudo mount --bind / "$whole"
truncate -s 64M "$work/d.img"
mkfs.vfat "$work/d.img" >/dev/null
sudo mount -o "loop,uid=$(id -u),gid=$(id -g),utf8" "$work/d.img" /mnt/d
# 確かめられないマウント(上に重ねられて無いように見えるものと、届かないもの)があっても、エージェントが動くことも見る
sudo mkdir -p /srv/covered/whole /srv/closed/whole
sudo mount --bind / /srv/covered/whole
sudo mount -t tmpfs none /srv/covered
sudo mount --bind / /srv/closed/whole
sudo chmod 700 /srv/closed
"$bun" -e '
  const [mounts, ...wants] = process.argv.slice(1);
  const { hiddenPlaces } = await import(mounts);
  const got = await hiddenPlaces([]);
  const missing = wants.filter((w) => !got.includes(w));
  if (missing.length > 0) throw new Error(`${missing.join("、")} が見つかりません: ${got.join("、")}`);
' "$scripts/../src/infra/agent/claude/mounts.ts" "$whole" /srv/covered/whole /srv/closed/whole
env HOME="$work/home" PATH="$work/fake:$PATH" ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$work/port")" ANTHROPIC_API_KEY=dummy \
  "$bun" "$scripts/mount-guard.ts" /mnt/d /mnt/wslg/distro "$whole" || { echo '::error::ほかのマウントの守りに NG があります'; exit 1; }

# 偽の ssh と署名の設定がほかの確かめに混ざらないよう、最後に流す。
# 署名付きのコミットと push と PR の確かめ(--git)。鍵はその場で作り、gh と ssh は、手元の bare のリポを GitHub に見立てる偽物にする
mkdir -p "$work/remotes/me" "$work/home/.ssh"
ssh-keygen -q -t ed25519 -N '' -C check -f "$work/home/.ssh/check"
echo "check@example.invalid $(cat "$work/home/.ssh/check.pub")" >"$work/signers"
cat >"$work/signer" <<'FAKE'
#!/bin/sh
for f; do :; done
if grep -q check-refused "$f"; then echo '承認が断られました' >&2; exit 1; fi
exec ssh-keygen "$@"
FAKE
cat >"$work/fake/ssh" <<FAKE
#!/bin/sh
for c; do :; done
cd "$work/remotes" && exec sh -c "\$c"
FAKE
cat >"$work/fake/gh" <<FAKE
#!/bin/sh
remotes="$work/remotes/me"
case "\$1 \$2" in
  'auth status') ;;
  'repo create')
    git init -q --bare -b main "\$remotes/\$3.git" && cd "\$remotes/\$3.git" &&
      git update-ref refs/heads/main "\$(git commit-tree -m init "\$(git hash-object -w -t tree /dev/null)")" ;;
  'repo view') echo "me/\$3" ;;
  'repo clone') git clone -q "git@github.com:me/\$3.git" "\$4" ;;
  # サンドボックスの中で動くので、worktree に印を残す
  'pr create') echo made >made-pr && echo https://github.com/me/x/pull/1 ;;
  'pr list') if find "$work/home" -name made-pr | grep -q .; then echo '[{"number":1}]'; else echo '[]'; fi ;;
  'api '*/commits/*)
    name="\${2#repos/me/}"
    if git -C "\$remotes/\${name%%/*}.git" -c gpg.ssh.allowedSignersFile="$work/signers" verify-commit "\${2##*/}"; then echo 'true valid'; else echo 'false unsigned'; fi ;;
  'api '*/git/ref/*)
    name="\${2#repos/me/}"
    git -C "\$remotes/\${name%%/*}.git" show-ref --verify "refs/\${2#*/git/ref/}" ;;
  *) echo "知らない呼び出し: \$*" >&2; exit 1 ;;
esac
FAKE
chmod +x "$work/signer" "$work/fake/ssh" "$work/fake/gh"
cat >"$work/home/.gitconfig" <<CONFIG
[user]
  name = check
  email = check@example.invalid
  signingkey = $work/home/.ssh/check.pub
[gpg]
  format = ssh
[gpg "ssh"]
  program = $work/signer
[commit]
  gpgsign = true
CONFIG
env HOME="$work/home" SHELL=/usr/bin/false BUN_BE_BUN=1 PATH="$work/fake:$PATH" TMPDIR=/mnt/c/Users/Someone/Temp \
  ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$work/port")" ANTHROPIC_API_KEY=dummy \
  "$work/app/wsl-check" "$work/app/wsl-check.js" --distro fake --git | tee "$work/git.txt" || true
# 実行の要約にも出す(ログを開かなくても、落ちた理由が分かるように)
grep -E '^(NG|OK  承認)' "$work/git.txt" | sed 's/^/::notice::/' || true
for want in 'OK  push: ' 'OK  中からの gh pr create' 'OK  rebase -i のあとの force' 'OK  タグの push' 'OK  承認を断ったときのコミット: 失敗しました' '全部通りました'; do
  grep -q -- "$want" "$work/git.txt" || { echo "::error::--git の結果に「$want」がありません"; exit 1; }
done
