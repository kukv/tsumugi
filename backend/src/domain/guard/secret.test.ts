import { describe, expect, test } from "bun:test";
import { mentionsSecret, reasonSecret, secretTargets, touchesSecret } from "./guard";

const support = "/Users/me/Library/Application Support/dev.kukv.tsumugi";
const secret = `${support}/remote`;
const winSecret = "C:\\Users\\me\\AppData\\Roaming\\dev.kukv.tsumugi\\remote";

test("拒否の文", () => {
  expect(reasonSecret).toBe(
    "tsumugi: リモート接続の鍵の置き場所には触れません。探す範囲に含まれるときは、範囲を狭めてください。",
  );
});

describe("touchesSecret", () => {
  test.each([
    ["そのもの", secret, false, true],
    ["中のファイル", `${secret}/key`, false, true],
    ["大文字", `${secret.replace("remote", "REMOTE")}/key`, false, true],
    ["s の別字", `${secret.replace("tsumugi", "t\u017fumugi")}/key`, false, true],
    ["親を探す", "/Users/me/Library", true, true],
    ["根を探す", "/", true, true],
    ["親を読む", "/Users/me/Library", false, false],
    ["隣の設定", `${support}/remote.json`, true, false],
    ["隣の添付", `${support}/attachments/a/x.png`, true, false],
    ["名前が似たフォルダ", `${support}/remote2/x`, true, false],
  ])("unix: %s", (_n, p, covers, want) => {
    expect(touchesSecret(p, covers, secret, "unix")).toBe(want);
  });

  test.each([
    ["バックスラッシュ", `${winSecret}\\key`, false, true],
    ["/ と大文字", "c:/users/me/appdata/roaming/dev.kukv.tsumugi/REMOTE/key", false, true],
    ["末尾の . ", `${winSecret}.\\key`, false, true],
    ["末尾の空白", `${winSecret} \\key`, false, true],
    ["代替ストリーム", `${winSecret}::$INDEX_ALLOCATION\\key`, false, true],
    ["\\\\?\\ の前置き", `\\\\?\\${winSecret}\\key`, false, true],
    ["\\\\.\\ の前置き", `\\\\.\\${winSecret}\\key`, false, true],
    ["Git Bash の形", "/c/Users/me/AppData/Roaming/dev.kukv.tsumugi/remote", false, true],
    ["ドライブの根を探す", "C:\\", true, true],
    ["隣の設定", "C:\\Users\\me\\AppData\\Roaming\\dev.kukv.tsumugi\\remote.json", true, false],
    ["別のドライブ", "D:\\", true, false],
  ])("windows: %s", (_n, p, covers, want) => {
    expect(touchesSecret(p, covers, winSecret, "windows")).toBe(want);
  });
});

describe("mentionsSecret", () => {
  test.each([
    ["cat ~/Library/Application\\ Support/dev.kukv.tsumugi/remote/key", true],
    ['cat "$HOME/Library/Application Support/dev.kukv.tsumugi/remote"', true],
    ["cat x/dev.kukv.tsumugi/'remote'/key", true],
    ["cat x/dev.kukv.tsumugi//./remote/key", true],
    ["cat /c/Users/me/AppData/Roaming/DEV.KUKV.TSUMUGI/remote/key", true],
    ["type C:\\Users\\me\\AppData\\Roaming\\dev.kukv.tsumugi\\remote\\key", true],
    ["cat x/dev.kukv.tsumugi/remote.json x/dev.kukv.tsumugi/remote/key", true],
    ["cat x/dev.kukv.tsumugi/remote.json", false],
    ["ls x/dev.kukv.tsumugi/remote-2 x/dev.kukv.tsumugi/remote_2", false],
    ["git remote -v", false],
    ["ls remote/", false],
  ])("%s", (command, want) => {
    expect(mentionsSecret(command, secret, "unix")).toBe(want);
  });

  test.each([
    ["type C:\\Users\\me\\AppData\\Roaming\\dev.kukv.tsumugi\\remote\\key", true],
    ["type %APPDATA%\\DEV.KUKV.TSUMUGI\\Remote\\key", true],
    ["type %APPDATA%\\dev.kukv.tsumugi\\remote.\\key", true],
    ["cat x/dev.kukv.tsumugi/remote./key", true],
    ["type %APPDATA%\\dev.kukv.tsumugi\\remote.json", false],
  ])("windows: %s", (command, want) => {
    expect(mentionsSecret(command, winSecret, "windows")).toBe(want);
  });

  test("守るフォルダの末尾 2 要素を引数から取る", () => {
    expect(mentionsSecret("cat a/b/key", "/x/a/b", "unix")).toBe(true);
    expect(mentionsSecret("cat dev.kukv.tsumugi/remote", "/x/a/b", "unix")).toBe(false);
  });
});

describe("secretTargets", () => {
  const cwd = "/repo";
  const home = "/Users/me";
  const unix = (tool: string, input: unknown) => secretTargets(tool, input, cwd, home, "unix");
  const win = (tool: string, input: unknown) => secretTargets(tool, input, "C:\\repo", "C:\\Users\\me", "windows");
  const file = (path: string) => ({ path, covers: false });
  const tree = (path: string) => ({ path, covers: true });

  test.each(["Read", "Edit", "Write", "MultiEdit"])("%s は file_path を読む", (tool) => {
    expect(unix(tool, { file_path: "/a/b" })).toEqual([file("/a/b")]);
  });

  test("NotebookEdit は notebook_path を読む", () => {
    expect(unix("NotebookEdit", { notebook_path: "/a/n.ipynb" })).toEqual([file("/a/n.ipynb")]);
  });

  test("相対パスは cwd からつなぎ、.. はたたまない", () => {
    expect(unix("Read", { file_path: "../x" })).toEqual([file("/repo/../x")]);
  });

  test("~ と ~/ は home に直す", () => {
    expect(unix("Read", { file_path: "~" })).toEqual([file("/Users/me")]);
    expect(unix("Read", { file_path: "~/a" })).toEqual([file("/Users/me/a")]);
    expect(win("Read", { file_path: "~\\a" })).toEqual([file("C:/Users/me/a")]);
  });

  test("Windows の書き方は canon してから扱う", () => {
    expect(win("Read", { file_path: "/c/x" })).toEqual([file("C:/x")]);
    expect(win("Read", { file_path: "a\\b" })).toEqual([file("C:/repo/a/b")]);
  });

  test("Windows の絶対でも相対でもない書き方は、つながずに残す", () => {
    expect(win("Read", { file_path: "/tmp/x" })).toEqual([file("/tmp/x")]);
    expect(win("Read", { file_path: "C:x" })).toEqual([file("C:x")]);
  });

  test("前後の空白があれば、書かれたままと除いた形の両方を読む", () => {
    expect(unix("Read", { file_path: " /s/k" })).toEqual([file("/repo/ /s/k"), file("/s/k")]);
    expect(unix("Write", { file_path: "/s/k\n" })).toEqual([file("/s/k\n"), file("/s/k")]);
    expect(unix("Grep", { path: " /s" })).toEqual([tree("/repo/ /s"), tree("/s")]);
    expect(unix("LS", { path: "/s " })).toEqual([tree("/s "), tree("/s")]);
    expect(unix("mcp__x__y", { p: " /s/k " })).toEqual([tree("/repo/p"), tree("/repo/ /s/k "), tree("/s/k")]);
    expect(unix("mcp__x__y", { p: "/s/k\n" })).toEqual([tree("/repo/p"), tree("/s/k\n"), tree("/s/k")]);
    expect(unix("Glob", { path: "/p", pattern: " /s/*" })).toEqual([tree("/p"), tree("/p/ /s"), tree("/s")]);
    expect(unix("Glob", { path: " /p", pattern: "a/*" })).toEqual([
      tree("/repo/ /p"),
      tree("/p"),
      tree("/repo/ /p/a"),
      tree("/p/a"),
    ]);
  });

  test("空白だけの path は、検索の道具では cwd、ほかの道具では飛ばす", () => {
    expect(unix("Grep", { path: "  " })).toEqual([tree("/repo/  "), tree("/repo")]);
    expect(unix("Read", { file_path: "  " })).toEqual([file("/repo/  ")]);
    expect(unix("mcp__x__y", "\n")).toEqual([tree("/repo/\n")]);
  });

  test("空白を除いた形が読めなければ undefined", () => {
    expect(unix("Read", { file_path: " ~other/x" })).toBeUndefined();
    expect(unix("Grep", { path: " ~other" })).toBeUndefined();
    expect(win("Glob", { pattern: " C:*" })).toBeUndefined();
    expect(unix("Glob", { pattern: " ~other/*" })).toBeUndefined();
  });

  test("Windows の /cygdrive/c/ は C:/ とみなす", () => {
    expect(win("Read", { file_path: "/cygdrive/c/x" })).toEqual([file("C:/x")]);
    expect(win("Grep", { path: "/cygdrive/c" })).toEqual([tree("C:/")]);
    expect(win("Glob", { pattern: "/cygdrive/c/x/*" })).toEqual([tree("C:/repo"), tree("C:/x")]);
    expect(win("mcp__x__y", ["/cygdrive/D/x"])).toEqual([tree("D:/x")]);
    expect(win("mcp__x__y", ["/cygdrive/c/"])).toEqual([]);
    expect(win("Read", { file_path: "/cygdrive/cc/x" })).toEqual([file("/cygdrive/cc/x")]);
    expect(unix("Read", { file_path: "/cygdrive/c/x" })).toEqual([file("/cygdrive/c/x")]);
  });

  test("Read は file_path が無ければ undefined、書き込みの道具は空", () => {
    expect(unix("Read", {})).toBeUndefined();
    expect(unix("Read", { notebook_path: "/a" })).toBeUndefined();
    for (const tool of ["Edit", "Write", "MultiEdit", "NotebookEdit"]) {
      expect(unix(tool, {})).toEqual([]);
    }
  });

  test.each([
    ["Read", { file_path: 3 }],
    ["Read", "x"],
    ["Write", null],
    ["NotebookEdit", { notebook_path: null }],
    ["Read", { file_path: "~other/x" }],
    ["Grep", { path: 3 }],
    ["Grep", { path: "~other" }],
    ["LS", []],
    ["Glob", { pattern: 3 }],
    ["Glob", { pattern: "~other/*" }],
  ])("読めない入力は undefined: %s %j", (tool, input) => {
    expect(unix(tool, input)).toBeUndefined();
  });

  test.each(["Grep", "Glob", "LS"])("%s は path を読み、無ければ cwd", (tool) => {
    expect(unix(tool, { path: "/a" })).toEqual([tree("/a")]);
    expect(unix(tool, {})).toEqual([tree("/repo")]);
  });

  test.each<[string, string, string]>([
    ["記号より手前のフォルダ", "/Users/me/Library/**/key", "/Users/me/Library"],
    ["相対は path からつなぐ", "a/b*/c", "/p/a"],
    ["~ は home", "~/Library/*", "/Users/me/Library"],
    ["根", "/*", "/"],
    ["記号が無ければ全体", "a/b", "/p/a/b"],
  ])("Glob の pattern: %s", (_n, pattern, want) => {
    expect(unix("Glob", { path: "/p", pattern })).toEqual([tree("/p"), tree(want)]);
  });

  test("Glob の pattern の先頭に記号があれば足さない", () => {
    expect(unix("Glob", { pattern: "**/*.ts" })).toEqual([tree("/repo")]);
  });

  test("Glob の pattern: Windows のドライブの根", () => {
    expect(win("Glob", { pattern: "C:\\*" })).toEqual([tree("C:/repo"), tree("C:/")]);
  });

  test.each<[string, string]>([
    ["/Users/me/Library/Application\\ Support/x/*", "/Users/me/Library"],
    ["/Users/me/Library/rem@(ote)/*", "/Users/me/Library"],
    ["/Users/me/Library/x)/y", "/Users/me/Library"],
  ])("Glob の pattern: \\ と括弧の手前で切る: %s", (pattern, want) => {
    expect(unix("Glob", { path: "/p", pattern })).toEqual([tree("/p"), tree(want)]);
  });

  test("Glob の pattern の .. は、1 つの要素のときだけ断る", () => {
    expect(unix("Glob", { pattern: "app/[...slug]/page.tsx" })).toEqual([tree("/repo"), tree("/repo/app")]);
    expect(unix("Glob", { pattern: "*/a..b" })).toEqual([tree("/repo")]);
  });

  test.each(["C:*", "c:x", "C:**/key", "C:*/x", "C:[a]/x"])(
    "Glob の pattern: Windows のドライブの相対は undefined: %s",
    (pattern) => {
      expect(win("Glob", { pattern })).toBeUndefined();
    },
  );

  test.each(["*/../../x", "a/{..,b}/x", "a/{b,..}", "*/.."])(
    "Glob の pattern の記号より後ろに .. があれば undefined: %s",
    (pattern) => {
      expect(unix("Glob", { pattern })).toBeUndefined();
    },
  );

  test.each(["Bash", "PowerShell", "Monitor"])("%s はパスを取り出さない", (tool) => {
    expect(unix(tool, { command: "cat /a" })).toEqual([]);
  });

  test("ほかの道具は、入れ子の中の文字列をすべて読む", () => {
    expect(unix("Artifact", { files: { a: "/s/k" }, root: "/r" })).toEqual(
      ["/repo/files", "/repo/a", "/s/k", "/repo/root", "/r"].map(tree),
    );
    expect(unix("mcp__x__y", { list: [{ p: "rel" }, "~/a"] })).toEqual(
      ["/repo/list", "/repo/p", "/repo/rel", "/Users/me/a", "/repo/~/a"].map(tree),
    );
    expect(unix("mcp__x__y", "/a")).toEqual([tree("/a")]);
  });

  test("ほかの道具は、キー名も値と同じに読む", () => {
    expect(unix("mcp__x__y", { "/s/k": 1, "~/a": null })).toEqual([
      tree("/s/k"),
      tree("/Users/me/a"),
      tree("/repo/~/a"),
    ]);
  });

  test.each([3, null, undefined, {}])("ほかの道具は、どんな形の入力でも undefined にしない: %j", (input) => {
    expect(unix("mcp__x__y", input)).toEqual([]);
  });

  test("ほかの道具の文字列でない値は無視する", () => {
    expect(unix("mcp__x__y", [3, null, true])).toEqual([]);
  });

  test("ほかの道具の file:// は外して、% を解く", () => {
    expect(unix("mcp__x__y", ["file:///a/b%20c"])).toEqual([tree("/a/b c")]);
    expect(unix("mcp__x__y", ["file://localhost/a"])).toEqual([tree("/a")]);
    expect(unix("mcp__x__y", ["file:///a/100%"])).toEqual([tree("/a/100%")]);
    expect(win("mcp__x__y", ["file:///C:/x"])).toEqual([tree("C:/x")]);
    expect(win("mcp__x__y", ["file://C:/x"])).toEqual([tree("C:/x")]);
    expect(win("mcp__x__y", ["file:/C:/x"])).toEqual([tree("C:/x")]);
  });

  test("ほかの道具の / が 1 つの file: も外す", () => {
    expect(unix("mcp__x__y", ["file:/a/b%20c"])).toEqual([tree("/a/b c")]);
  });

  test("ほかの道具の file: の壊れた % があっても、正しい %XX は解く", () => {
    expect(unix("mcp__x__y", ["file:///a%20b/100%/%E3%81%82%zz"])).toEqual([tree("/a b/100%/あ%zz")]);
  });

  test("ほかの道具の、パスと見ない文字列は飛ばす", () => {
    const input = [`/${"a".repeat(4096)}`, "", "/", "//", "/".repeat(5000), "file:///"];
    expect(unix("mcp__x__y", input)).toEqual([]);
    expect(win("mcp__x__y", ["C:\\", "c:/", "/c/", "\\", "\\\\?\\C:\\"])).toEqual([]);
    expect(unix("mcp__x__y", `/${"a".repeat(4095)}`)).toHaveLength(1);
  });

  test("ほかの道具は、改行や NUL があっても、全体を 1 つのパスとして読む", () => {
    expect(unix("mcp__x__y", ["a\nb", "a\0b"])).toEqual([tree("/repo/a\nb"), tree("/repo/a\0b")]);
  });

  test("ほかの道具の ~ で始まる文字列は、展開した形と cwd につないだ形の両方を読む", () => {
    expect(unix("mcp__x__y", "~")).toEqual([tree("/Users/me"), tree("/repo/~")]);
    expect(unix("mcp__x__y", "~/../x")).toEqual([tree("/Users/me/../x"), tree("/repo/~/../x")]);
    expect(unix("mcp__x__y", "~x/../k")).toEqual([tree("/repo/~x/../k")]);
    expect(win("mcp__x__y", "~\\a")).toEqual([tree("C:/Users/me/a"), tree("C:/repo/~/a")]);
  });

  test("長い ~ のパスは、展開してからたたむ", () => {
    expect(unix("mcp__x__y", `~${"/".repeat(5000)}../k`)).toEqual([tree("/Users/k"), tree("/repo/k")]);
  });

  test("長い Windows の前置きのパスは、ドライブや共有名を残してたたむ", () => {
    const long = "\\".repeat(5000);
    expect(win("mcp__x__y", `\\\\?\\C:\\s${long}k`)).toEqual([tree("C:/s/k")]);
    expect(win("mcp__x__y", `\\\\srv\\share${long}remote\\key`)).toEqual([tree("//srv/share/remote/key")]);
  });

  test("ほかの道具の 4096 文字を超える文字列は、字面でたたんで短くなれば読む", () => {
    expect(unix("mcp__x__y", `${"/".repeat(5000)}s/k`)).toEqual([tree("/s/k")]);
    expect(unix("mcp__x__y", `${"./".repeat(3000)}../x`)).toEqual([tree("/x")]);
    expect(unix("mcp__x__y", `/s/${"a/../".repeat(2000)}k`)).toEqual([tree("/s/k")]);
    expect(win("mcp__x__y", `C:\\s${"\\".repeat(5000)}k`)).toEqual([tree("C:/s/k")]);
  });
});
