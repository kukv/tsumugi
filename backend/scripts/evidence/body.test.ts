import { describe, expect, test } from "bun:test";
import { readBody } from "./body";

describe("readBody", () => {
  test("種類と決まった書き出しの行を読む", () => {
    const body = readBody(
      "## 種類\r\n\r\n- 修正\r\n\r\n## 設計\r\n\r\n- 決めたこと: docs/a.md\r\n- 決めたこと:会話 2027-01-03 やめる\r\n" +
        "\r\n## 確認したこと\r\n\r\n- 落とせるテストが無い理由: 文言だけ\r\n- 代わりの確かめ方: 目で比べた\r\n",
    );
    expect(body.kinds).toEqual(["修正"]);
    expect(body.decisions).toEqual(["docs/a.md", "会話 2027-01-03 やめる"]);
    expect(body.noFailingTest).toBe("文言だけ");
    expect(body.alternative).toBe("目で比べた");
  });

  test("全角のコロンでも読む", () => {
    expect(readBody("- 消したか緩めたテストの理由\uFF1A機能ごと消した").removal).toBe("機能ごと消した");
  });

  test.each([
    ["コメントの中", "<!--\n- 消したか緩めたテストの理由: 例\n-->"],
    ["閉じていないコメントの中", "<!--\n- 消したか緩めたテストの理由: 例"],
    ["コードの例の中", "```\n- 消したか緩めたテストの理由: 例\n```"],
    ["空", "- 消したか緩めたテストの理由:"],
    ["なし", "- 消したか緩めたテストの理由: なし。"],
    ["埋めていない枠", "- 消したか緩めたテストの理由: <理由>"],
    ["記号だけ", "- 消したか緩めたテストの理由: …"],
  ])("%sなら、書いていないとみなす", (_, text) => {
    expect(readBody(text).removal).toBeUndefined();
  });

  test("種類を絞らずに残せば、残したもの全部を返す", () => {
    expect(readBody("## 種類\n- 修正\n- 機能\n- 作り直し\n- そのほか\n## 背景").kinds).toHaveLength(4);
  });

  test("種類の節の外に書いたものは、種類に数えない", () => {
    expect(readBody("## 種類\n\n## 背景\n\n- 修正\n").kinds).toEqual([]);
  });
});
