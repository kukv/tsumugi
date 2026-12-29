// 鍵の代わりに、一時ディレクトリに作った偽の置き場所を使う。
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cannotSymlink, cleanup, symlink, tempDir } from "./helpers.test";
import { checkSecrets } from "./secret";

afterEach(cleanup);

const denied = { deny: true, reason: "tsumugi: リモート接続の鍵の置き場所は読めません。" } as const;
const allowed = { deny: false } as const;

// root/home の下に、状態の置き場所と担当の worktree を作る。exists が false なら鍵の置き場所はまだ作らない。
function setup(exists = true) {
  const home = path.join(tempDir(), "home");
  const support = path.join(home, "Application Support", "dev.kukv.tsumugi-check");
  const remote = path.join(support, "remote");
  const wt = path.join(home, "work", "wt");
  mkdirSync(path.join(support, "attachments"), { recursive: true });
  mkdirSync(wt, { recursive: true });
  if (exists) {
    mkdirSync(remote);
    writeFileSync(path.join(remote, "key"), "偽の鍵");
  }
  const check = (tool: string, input: unknown, cwd = wt) => checkSecrets([remote], home, tool, input, cwd);
  return { home, support, remote, wt, check };
}

// 大文字と小文字を区別しない fs か(macOS と Windows の既定)。
const ignoresCase = (() => {
  const dir = tempDir();
  mkdirSync(path.join(dir, "a"));
  const got = existsSync(path.join(dir, "A"));
  cleanup();
  return got;
})();

describe("checkSecrets", () => {
  test.each([true, false])("鍵の置き場所を指すパスを拒否する(置き場所がある: %p)", async (exists) => {
    const { home, support, remote, wt, check } = setup(exists);
    const key = path.join(remote, "key");
    for (const [tool, input] of [
      ["Read", { file_path: key }],
      ["Read", { file_path: remote }],
      ["Read", { file_path: path.relative(wt, key) }],
      ["Read", { file_path: `~/${path.relative(home, key)}` }],
      ["Read", { file_path: `${support}/attachments/../remote/key` }],
      ["Write", { file_path: key, content: "" }],
      ["NotebookEdit", { notebook_path: key }],
      ["Grep", { pattern: "x", path: remote }],
      ["Glob", { pattern: `${remote}/*` }],
      ["Artifact", { file_paths: [path.join(wt, "a.png"), key] }],
      ["Artifact", { files: { "a.txt": { from: key } } }],
      ["Artifact", { root: support, files: { "a.txt": "remote/key" } }],
      ["mcp__files__read", { uri: pathToFileURL(key).href }],
      ["mcp__shell__run", { command: `cat "${key}"` }],
      ["Bash", { command: `cat "${key}"` }],
      ["Monitor", { command: `tail -f "${key}"` }],
    ] as const) {
      expect({ tool, input, got: await check(tool, input) }).toEqual({ tool, input, got: denied });
    }
  });

  test("Grep は、鍵の置き場所より上のフォルダも拒否する", async () => {
    const { home, support, wt, check } = setup();
    expect(await check("Grep", { pattern: "x", path: support })).toEqual(denied);
    expect(await check("Grep", { pattern: "x", path: home })).toEqual(denied);
    expect(await check("Grep", { pattern: "x", path: "../.." })).toEqual(denied);
    // path が無ければ作業ディレクトリを読む
    expect(await check("Grep", { pattern: "x" }, home)).toEqual(denied);
    expect(await check("Grep", { pattern: "x" }, wt)).toEqual(allowed);
    expect(await check("Grep", { pattern: "x", path: path.join(support, "attachments") })).toEqual(allowed);
  });

  test("ほかの場所と、文の中の名前は通す", async () => {
    const { home, support, remote, wt, check } = setup();
    for (const [tool, input] of [
      ["Read", { file_path: path.join(wt, "remote", "key") }],
      ["Read", { file_path: path.join(support, "attachments", "a", "b.txt") }],
      ["Read", { file_path: path.join(support, "remote-notes") }],
      ["Glob", { pattern: "**/*.ts", path: home }],
      // 書く中身と探す文は、パスではない
      ["Write", { file_path: path.join(wt, "a.md"), content: remote }],
      ["Grep", { pattern: remote }],
      ["mcp__tsumugi__ws_msg", { to: "lead", text: remote }],
      ["TodoWrite", { todos: [{ content: "x\0y" }, { content: "a".repeat(5000) }] }],
      ["ListMcpResourcesTool", undefined],
    ] as const) {
      expect({ tool, input, got: await check(tool, input) }).toEqual({ tool, input, got: allowed });
    }
  });

  test.skipIf(cannotSymlink)("リンク越しでも拒否する", async () => {
    const { support, remote, wt, check } = setup();
    symlink(remote, path.join(wt, "keys"), "dir");
    symlink(path.join(remote, "key"), path.join(wt, "k"));
    symlink(support, path.join(wt, "s"), "dir");
    for (const p of ["keys/key", "k", "s/remote/key"]) {
      expect(await check("Read", { file_path: path.join(wt, p) })).toEqual(denied);
      expect(await check("Read", { file_path: p })).toEqual(denied);
    }
    expect(await check("Grep", { pattern: "x", path: path.join(wt, "s") })).toEqual(denied);
  });

  test.skipIf(cannotSymlink)("たどりきれないリンクは拒否する", async () => {
    const { wt, check } = setup();
    symlink("b", path.join(wt, "a"));
    symlink("a", path.join(wt, "b"));
    expect(await check("Read", { file_path: path.join(wt, "a") })).toEqual({
      deny: true,
      reason: "tsumugi: ツールの呼び出しを確認できませんでした。",
    });
  });

  // 名前だけでは見分けられないよう、上のフォルダの大文字と小文字を変える(Grep は置き場所の名前を含まない)
  test.skipIf(!ignoresCase)("大文字と小文字だけが違う書き方でも拒否する", async () => {
    const { home, check } = setup();
    const other = path.join(path.dirname(home), "HOME");
    expect(await check("Grep", { pattern: "x", path: other })).toEqual(denied);
  });

  // macOS の /System/Volumes/Data からの書き方でも拒否する。CI の Windows の確かめがこの名前で除いている
  test.skipIf(process.platform !== "darwin")("MacDataVolume", async () => {
    const { home, check } = setup();
    expect(await check("Grep", { pattern: "x", path: `/System/Volumes/Data${home}` })).toEqual(denied);
  });

  test.skipIf(process.platform !== "win32")("Windows の書き方の違いでも拒否する", async () => {
    const { home, check } = setup();
    const gitBash = home.replace(/^([A-Za-z]):/, "/$1").replaceAll("\\", "/");
    for (const p of [gitBash, `\\\\?\\${home}`, home.slice(2), `${home}.`]) {
      expect({ p, got: await check("Grep", { pattern: "x", path: p }) }).toEqual({ p, got: denied });
    }
  });

  test("取り消されたら拒否する", async () => {
    const { home, remote, wt } = setup();
    const got = await checkSecrets([remote], home, "Read", { file_path: "a.txt" }, wt, AbortSignal.abort());
    expect(got.deny).toBe(true);
  });
});
