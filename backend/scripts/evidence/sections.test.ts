import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { headings, readSections } from "./sections";

test.each([
  ["無い", "## 変更内容\n\nある", "missing"],
  ["深さの違う見出し", "### 背景\n\nある", "missing"],
  ["コメントの中の見出し", "<!--\n## 背景\n\nある\n-->", "missing"],
  ["コードの例の中の見出し", "```\n## 背景\n\nある\n```", "missing"],
  ["空", "## 背景\n\n## 変更内容\n\nある", "empty"],
  ["コメントだけ", "## 背景\n\n<!-- 理由を書く -->", "empty"],
  ["閉じていないコメントだけ", "## 背景\n\n<!-- 理由を書く", "empty"],
  ["記号だけ", "## 背景\n\n- …", "empty"],
  ["なし", "## 背景\n\n- なし。", "none"],
  ["飾りの付いたなし", "## 背景\n\n**特になし**", "none"],
  ["なしで始まる文", "## 背景\n\nなしで済ませていた確かめを足す", "written"],
  ["改行が CRLF", "## 背景\r\n\r\nある\r\n", "written"],
  ["コードだけ", "## 背景\n\n```\n…\n```", "written"],
  ["小見出しの下だけ", "## 背景\n\n### 何が起きたか\n", "written"],
  ["コメントの記号を、文の中のコードに書いた", "## 変更内容\n\n`<!--` を読む\n\n## 背景\n\nある", "written"],
])("%s", (_, text, content) => {
  expect(readSections(text)("背景")).toBe(content as ReturnType<ReturnType<typeof readSections>>);
});

test("見出しの一覧が、PR のテンプレートと合う", () => {
  const template = readFileSync(path.join(import.meta.dir, "../../../.github/pull_request_template.md"), "utf8");
  expect([...template.matchAll(/^## (.+)$/gm)].map(([, heading]) => heading)).toEqual(Object.keys(headings));
});
