import { describe, expect, test } from "bun:test";
import { compareTests, hasTests } from "./tests";

const file = "backend/src/a.test.ts";

const compare = (before: string, after: string, at = file) =>
  compareTests(new Map([[file, before]]), new Map([[at, after]]));

const loosened = (before: string, after: string, at = file) =>
  compare(before, after, at)
    .filter((change) => change.loosened)
    .map((change) => change.message);

const one = `test("足す", () => { expect(add(1, 2)).toBe(3); expect(add(0, 0)).toBe(0); });`;
const two = `test("引く", () => { expect(sub(1, 2)).toBe(-1); });`;

describe("消えたか緩んだテストを見つける", () => {
  test.each([
    ["消した", `${one}\n${two}`, one, ["テストが消えた: 引く"]],
    ["skip を足した", one, one.replace("test(", "test.skip("), ["skip を足した: 足す"]],
    [
      "describe ごと飛ばした",
      `describe("算", () => { ${one} })`,
      `describe.skip("算", () => { ${one} })`,
      ["skip を足した: 算 > 足す"],
    ],
    ["条件を広げた", `test.skipIf(win)("a", f)`, `test.skipIf(true)("a", f)`, ["skipIf(true) を足した: a"]],
    [
      "テストの中で飛ばした",
      `test("a", () => { f(); })`,
      `test("a", () => { test.skip(); f(); })`,
      ["skip を足した: a"],
    ],
    ["ほかを流さない指定を足した", one, `${one}\ntest.only("新しい", () => {})`, ["only を足した: 新しい"]],
    ["expect を減らした", one, one.replace("expect(add(0, 0)).toBe(0);", ""), ["expect が 2 から 1 に減った: 足す"]],
    [
      "確かめを弱くした",
      two,
      two.replace("toBe(-1)", "toBeTruthy()"),
      ["中身を比べる確かめが 1 から 0 に減った: 引く"],
    ],
    [
      "いつも通る確かめにした",
      two,
      two.replace("sub(1, 2)).toBe(-1)", "true).toBe(true)"),
      ["中身を比べる確かめが 1 から 0 に減った: 引く"],
    ],
    [
      "表の行を消した",
      `test.each([[1], [2]])("%s", f)`,
      `test.each([[1]])("%s", f)`,
      ["表の行が 2 から 1 に減った: %s"],
    ],
    [
      "名前の付いた表の行を消した",
      `const c = [1, 2]; test.each(c)("%s", f)`,
      `const c = [1]; test.each(c)("%s", f)`,
      ["表の行が 2 から 1 に減った: %s"],
    ],
    [
      "オブジェクトの表の行を消した",
      `const c = { a: 1, b: 2 }; test.each(Object.entries(c))("%s", f)`,
      `const c = { a: 1 }; test.each(Object.entries(c))("%s", f)`,
      ["表の行が 2 から 1 に減った: %s"],
    ],
    [
      "for で回す表の行を消した",
      `for (const x of [1, 2]) test(x, f)`,
      `for (const x of [1]) test(x, f)`,
      ["表の行が 2 から 1 に減った: x"],
    ],
    [
      "補助の expect を減らした",
      `const same = (a) => expect(a).toBe(1); ${two}`,
      two,
      ["expect が 1 から 0 に減った: (テストの外の補助)"],
    ],
  ])("%s", (_, before, after, messages) => {
    expect(loosened(before, after)).toEqual(messages);
  });

  test("ファイルごと消した", () => {
    expect(compareTests(new Map([[file, one]]), new Map())).toEqual([
      { path: file, line: undefined, message: "テストが消えた: 足す", loosened: true },
    ]);
  });
});

const pw = (head: string, inner = ""): string => `${head}\ntest.describe("群", () => { ${inner}\n${two} });\n${one}`;

describe("別の所に書いた指定も読む", () => {
  test.each([
    [
      "別名の条件を広げた",
      `const it = test.skipIf(!hasGit); it("a", f); test("b", f);`,
      `const it = test.skipIf(true); it("a", f); test("b", f);`,
      ["skipIf(true) を足した: a"],
    ],
    [
      "別名を skip で呼んだ",
      `const unix = test.skipIf(win); unix("a", f)`,
      `const unix = test.skipIf(win); unix.skip("a", f)`,
      ["skip を足した: a"],
    ],
    [
      "素の別名に条件を付けた",
      `const t = test; t("a", f)`,
      `const t = test.skipIf(win); t("a", f)`,
      ["skipIf(win) を足した: a"],
    ],
    [
      "別名の別名",
      `const a = test; const b = a; b("x", f)`,
      `const a = test.skip; const b = a; b("x", f)`,
      ["skip を足した: x"],
    ],
    [
      "describe の別名",
      `const d = describe; d("x", () => { test("a", f) })`,
      `const d = describe.skipIf(win); d("x", () => { test("a", f) })`,
      ["skipIf(win) を足した: x > a"],
    ],
    [
      "名前を変えて読み込んだ",
      `import { test as t } from "bun:test"; t("a", f)`,
      `import { test as t } from "bun:test"; t.skip("a", f)`,
      ["skip を足した: a"],
    ],
    [
      "条件で選ぶ別名",
      `const t = test; t("a", f)`,
      `const t = win ? test.skip : test; t("a", f)`,
      ["win ? test.skip : test を足した: a"],
    ],
    [
      "describe の中の test.skip(条件, 理由)",
      pw(""),
      pw("", `test.skip(win, "理由");`),
      ["skip(win) を足した: 群 > 引く"],
    ],
    [
      "ファイルの先頭の test.skip(条件)",
      pw(""),
      pw("test.skip(win);"),
      ["skip(win) を足した: 群 > 引く", "skip(win) を足した: 足す"],
    ],
    ["describe の中の引数の無い test.fixme()", pw(""), pw("", "test.fixme();"), ["fixme を足した: 群 > 引く"]],
    [
      "beforeEach の中の test.skip",
      pw(""),
      pw("", "test.beforeEach(() => test.skip(win));"),
      ["skip(win) を足した: 群 > 引く"],
    ],
  ])("%s", (_, before, after, messages) => {
    expect(loosened(before, after)).toEqual(messages);
  });

  test("別名で表を回しても、行数を数える", () => {
    const rows = (list: string): string => `const unix = test.skipIf(win); unix.each(${list})("%s", f)`;
    expect(loosened(rows("[1, 2]"), rows("[1]"))).toEqual(["表の行が 2 から 1 に減った: %s"]);
  });

  test("前からある指定は、緩めたとみなさない", () => {
    const old = pw("test.skip(win);", `test.beforeEach(() => test.skip(mac, "理由"));`);
    expect(loosened(old, `${old}\ntest("新しい", f);`)).toEqual([]);
  });
});

describe("止めすぎない", () => {
  test.each([
    ["足した", one, `${one}\n${two}`],
    ["改名した", one, one.replace("足す", "足し算")],
    ["並べ替えた", `${one}\n${two}`, `${two}\n${one}`],
    ["整形した", one, one.replaceAll("; ", ";\n  ")],
    ["表の行を足した", `test.each([[1]])("%s", f)`, `test.each([[1], [2]])("%s", f)`],
    ["新しいテストを OS で飛ばした", one, `${one}\ntest.skipIf(win)("新しい", () => {})`],
    ["describe で包んで中身はそのまま", one, `describe("算", () => { ${one} })`],
  ])("%s", (_, before, after) => {
    expect(loosened(before, after)).toEqual([]);
  });

  test("別のファイルに移したものは、消えたと数えない", () => {
    expect(loosened(one, one.replace("toBe(3)", "toBe(4)"), "backend/src/b.test.ts")).toEqual([]);
  });

  test("期待値の変更は、一覧に出すだけにする", () => {
    expect(compare(two, two.replace("-1", "1"))).toEqual([
      { path: file, line: 1, message: "中身が変わった: 引く", loosened: false },
    ]);
  });
});

const long = `test("古い", () => { const a = make(); a.add(1); a.add(2); expect(a.sum()).toBe(3); expect(a.size).toBe(2); });`;

test("名前と中身を一緒に直したものは、消えたと数えず、一覧に出すだけにする", () => {
  expect(compare(long, long.replace("古い", "新しい").replace("toBe(3)", "toBe(4)"))).toEqual([
    { path: file, line: 1, message: "名前と中身が変わった: 古い → 新しい", loosened: false },
  ]);
});

test("名前を変えて確かめを減らしたものは見つける", () => {
  expect(loosened(long, long.replace("古い", "新しい").replace("expect(a.size).toBe(2);", ""))).toEqual([
    "expect が 2 から 1 に減った: 新しい",
  ]);
});

test("消して、関係の無いテストを足しても、消えたと数える", () => {
  expect(loosened(long, two)).toEqual(["テストが消えた: 古い"]);
});

test("describe の名前だけを変えたものは、消えたと数えない", () => {
  expect(loosened(`describe("a", () => { ${two} })`, `describe("b", () => { ${two.replace("-1", "1")} })`)).toEqual([]);
});

test("移したときに緩めたものは見つける", () => {
  expect(loosened(two, two.replace("toBe(-1)", "toBeDefined()"), "backend/src/b.test.ts")).toEqual([
    "中身を比べる確かめが 1 から 0 に減った: 引く",
  ]);
});

test("補助だけのファイルは、流すものに入れない", () => {
  expect(hasTests("backend/src/helpers.test.ts", "export const make = () => 1;")).toBe(false);
  expect(hasTests(file, one)).toBe(true);
});

test("構文として読めないファイルは投げる", () => {
  expect(() => hasTests(file, "test(")).toThrow(/^backend\/src\/a\.test\.ts を構文として読めません: /);
});
