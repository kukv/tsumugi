// サンドボックスの中の git が署名のプログラムとして呼ぶ、取り次ぎの sh。
// 署名の対象を要求の置き場に書き、外の tsumugi(signing.ts)が返事を書くのを待つ。署名のほかの呼び出しは ssh-keygen に任せる。

// 中で待つ上限(秒)。Bash の道具の既定の上限(2 分)より先に、git をきれいに失敗させる。
export const relayLimit = 100;

// 要求の 1 行目は git の作業の場所(リードの、どの worktree の設定で署名するかを選ぶのに使う)。残りが署名の対象。
// 途中の中身を読まれないよう、書き終えてから .req に変える。git を途中で止めたときも、要求を残さない。
export function relayScript(box: string, limit = relayLimit): string {
  const dir = `'${box.replaceAll("'", `'\\''`)}'`;
  return `#!/bin/sh
[ "$1" = -Y ] && [ "$2" = sign ] || exec ssh-keygen "$@"
for buf; do :; done
box=${dir}
req=$(mktemp "$box/req/XXXXXXXXXX") || exit 1
id=\${req##*/}
trap 'rm -f "$req" "$req.req"' EXIT
trap 'exit 1' HUP INT TERM
{ pwd -P && cat "$buf"; } >"$req" && mv "$req" "$req.req" || exit 1
end=$(($(date +%s) + ${limit}))
while :; do
  [ -f "$box/res/$id.sig" ] && { cat "$box/res/$id.sig" >"$buf.sig"; exit; }
  [ -f "$box/res/$id.err" ] && { cat "$box/res/$id.err" >&2; exit 1; }
  [ "$(date +%s)" -ge "$end" ] && break
  sleep 0.05
done
echo "tsumugi: 署名を待つ上限を過ぎました。利用者に、1Password などの承認を出しているかを確かめてもらってください" >&2
exit 1
`;
}
