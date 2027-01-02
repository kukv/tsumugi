// PR の本文から、機械が読む所だけを取り出す。本文は信用しない入力なので、文字として比べるだけにする。

export type Kind = "修正" | "機能" | "作り直し" | "そのほか";

const kinds: readonly Kind[] = ["修正", "機能", "作り直し", "そのほか"];

// 行の書き出し。.github/pull_request_template.md と合わせる
export const labels = {
  decision: "決めたこと",
  notAsking: "人に聞く変更に当たらない理由",
  notLoosening: "判定を緩めていない理由",
  noFailingTest: "落とせるテストが無い理由",
  alternative: "代わりの確かめ方",
  removal: "消したか緩めたテストの理由",
} as const;

export interface Body {
  // 書いてある種類の全部。1 つに絞られていれば 1 件になる
  readonly kinds: readonly Kind[];
  readonly decisions: readonly string[];
  readonly notAsking: string | undefined;
  readonly notLoosening: string | undefined;
  readonly noFailingTest: string | undefined;
  readonly alternative: string | undefined;
  readonly removal: string | undefined;
}

export function readBody(text: string): Body {
  const lines = visibleLines(text);
  const values = (label: string): string[] =>
    lines.flatMap((line) => {
      const match = /^\s*[-*]\s*([^:\uFF1A]+?)\s*[:\uFF1A](.*)$/.exec(line);
      const value = match?.[2]?.trim() ?? "";
      return match?.[1] === label && isWritten(value) ? [value] : [];
    });
  return {
    kinds: kindsIn(lines),
    decisions: values(labels.decision),
    notAsking: values(labels.notAsking)[0],
    notLoosening: values(labels.notLoosening)[0],
    noFailingTest: values(labels.noFailingTest)[0],
    alternative: values(labels.alternative)[0],
    removal: values(labels.removal)[0],
  };
}

// 画面に出ないコメントと、例として書いたコードの中は読まない。閉じていないコメントは終わりまで。
function visibleLines(text: string): string[] {
  return text
    .replaceAll("\r\n", "\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/^(```|~~~)[\s\S]*?(?:^\1.*$|(?![\s\S]))/gm, "")
    .split("\n");
}

function kindsIn(lines: readonly string[]): Kind[] {
  const start = lines.findIndex((line) => /^##\s+種類\s*$/.test(line));
  if (start < 0) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  const section = (end < 0 ? rest : rest.slice(0, end)).map((line) => line.replace(/^\s*[-*]\s*/, "").trim());
  return kinds.filter((kind) => section.includes(kind));
}

// 理由が無いという意味の書き出し。言い切っているものだけを当て、「方法がないため」「無い API」のような理由の中の語は当てない
const subject =
  "(?:特に|とくに|今回|この\\s*PR|該当|理由|対象|変更|テスト|もの|こと|書く|消した|緩めた|落とせる|する|した|で|に|は|も|が|の|か|\\s)*";
const empty = new RegExp(
  `^${subject}(?:(?:なし|無し|ありません|不要|対象外|未定|未記入|該当しない|該当しません)(?:です)?(?=$|[\\s。．.、,，!！(（:\\uFF1A;；/／—–-])` +
    `|(?:無い|ない)(?:です)?(?=\\s*(?:$|[。．.、,，!！(（:\\uFF1A;；/／—–-]))` +
    `|(?:todo|tbd|n/?a|none)(?![a-z]))`,
  "i",
);

function isWritten(value: string): boolean {
  const plain = value.replace(/[*_`"「」『』]/g, "").trim();
  return /[\p{L}\p{N}]/u.test(plain) && !/^<[^>]*>$/.test(plain) && !empty.test(plain);
}
