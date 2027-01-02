// PR の本文の見出しと、中身が書いてあるかだけを見る。中身の文章は合否に使わない。

// 見出し。.github/pull_request_template.md と合わせる。optional は「なし」だけでもよいもの
export const headings = {
  背景: "required",
  変更内容: "required",
  設計: "optional",
  確認したこと: "required",
  "AI が決めたこと": "optional",
  確かめられなかったこと: "optional",
  関連: "optional",
} as const;

export type Heading = keyof typeof headings;

// missing は見出しが無い、empty は中身が空、none は「なし」だけ
export type Content = "missing" | "empty" | "none" | "written";

export function readSections(text: string): (heading: Heading) => Content {
  const contents = new Map<string, string>();
  let current: string | undefined;
  for (const line of visible(text).split("\n")) {
    const heading = /^ {0,3}##[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line)?.[1];
    if (heading !== undefined) {
      current = heading;
      contents.set(heading, contents.get(heading) ?? "");
    } else if (current !== undefined) {
      contents.set(current, `${contents.get(current) ?? ""}${line}\n`);
    }
  }
  return (heading) => {
    const content = contents.get(heading);
    if (content === undefined) {
      return "missing";
    }
    const plain = content.replace(/[^\p{L}\p{N}]/gu, "");
    return plain === "" ? "empty" : /^(?:特に)?(?:なし|無し)$/.test(plain) ? "none" : "written";
  };
}

// 画面に出ないコメントを消し、コードは「書いてある」ことだけを残す。閉じていないコメントは終わりまで
function visible(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replace(
      /^ {0,3}(```+|~~~+)[\s\S]*?(?:^ {0,3}\1.*$|(?![\s\S]))|`[^`\n]+`|<!--[\s\S]*?(?:-->|(?![\s\S]))/gm,
      (match) => (match.startsWith("<!--") ? "" : "コード"),
    );
}
