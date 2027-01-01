// Windows の Codex のコマンドを Git Bash で動かすための包み。
// Codex の既定のシェルは PowerShell で、設定では変えられない。ガードは bash の字面しか見分けられないので、
// 判定したコマンドをフックの答えで包み直し、判定したとおりに Git Bash に読ませる。

// Windows のコマンドラインの上限(32767 文字)より手前で断る。切れると、判定と違うものが動く。
const maxLength = 30_000;

// psQuote は PowerShell の単引用符の文字列にする。PowerShell は曲がった引用符も単引用符とみなす。
export function psQuote(s: string): string {
  return `'${s.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
}

// wrapCommand は、PowerShell から bash(bash.exe の場所)で command を動かす 1 行を返す。長すぎれば undefined。
// 先頭の & は bash・sh・cmd では構文の誤りになるので、モデルがほかのシェルを指定しても中身は動かない。
// 引数の中に " を入れない(Windows PowerShell 5.1 は、外のコマンドに渡す引数の " を崩す)。
// bash を起こせなければ $LASTEXITCODE が無いままなので、成功にしない。
export function wrapCommand(bash: string, command: string): string | undefined {
  const body = Buffer.from(command, "utf8").toString("base64");
  const wrapped =
    `& ${psQuote(bash)} -c 'source <(echo ${body}|/usr/bin/base64 -d)'` +
    "; if ($null -eq $LASTEXITCODE) { exit 127 }; exit $LASTEXITCODE";
  return wrapped.length > maxLength ? undefined : wrapped;
}

// unwrapCommand は、wrapCommand の 1 行を含む文(codex が起動の引数を足して知らせたものでもよい)から元のコマンドを返す。
// 包んだ形がちょうど 1 つ無ければ undefined。
export function unwrapCommand(text: string): string | undefined {
  const found = [...text.matchAll(/source <\(echo ([A-Za-z0-9+/]*={0,2})\|\/usr\/bin\/base64 -d\)/g)];
  const body = found[0]?.[1];
  if (found.length !== 1 || body === undefined) return undefined;
  const raw = Buffer.from(body, "base64");
  const command = raw.toString("utf8");
  // 途中で欠けたものを、元のコマンドとして見せない
  return Buffer.from(command, "utf8").toString("base64") === body ? command : undefined;
}
