import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cannotSymlink } from "../agent/helpers.test";
import { dropOutsideLinks } from "./links";

let temp: string;
let copy: string;
let outside: string;

function write(file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "keep");
}

function link(rel: string, target: string, type?: "junction"): void {
  mkdirSync(path.dirname(path.join(copy, rel)), { recursive: true });
  symlinkSync(target, path.join(copy, rel), type);
}

function exists(rel: string): boolean {
  return lstatSync(path.join(copy, rel), { throwIfNoEntry: false }) !== undefined;
}

// 外のフォルダの中身が変わっていないことを確かめる。
function untouched(): void {
  expect(readdirSync(outside, { recursive: true, encoding: "utf8" }).length).toBe(4);
  expect(readFileSync(path.join(outside, "dir", "s", "SKILL.md"), "utf8")).toBe("keep");
  expect(readFileSync(path.join(outside, "file"), "utf8")).toBe("keep");
}

beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), "tsumugi-configroot-"));
  copy = path.join(temp, "copy");
  outside = path.join(temp, "外");
  write(path.join(outside, "dir", "s", "SKILL.md"));
  write(path.join(outside, "file"));
  write(path.join(copy, "shared", "x", "SKILL.md"));
});

afterEach(() => rmSync(temp, { recursive: true, force: true }));

describe("dropOutsideLinks", () => {
  // [場合, [リンクの場所, 行き先] の並び]。mid のほかは全部消える
  test.skipIf(cannotSymlink).each<[string, [string, string][]]>([
    ["外のフォルダ", [[".claude/skills/x", "../../../外/dir"]]],
    ["外のファイル", [[".claude/commands/x.md", "../../../外/file"]]],
    [".claude そのもの", [[".claude", "../外/dir"]]],
    [".mcp.json", [[".mcp.json", "../外/file"]]],
    ["下のフォルダの .claude", [["packages/a/.claude/skills/x", "../../../../../外/dir"]]],
    ["大文字の名前", [[".CLAUDE/x", "../../外/dir"]]],
    ["大文字にすると同じ名前", [[".mcp.jſon", "../外/file"]]],
    [
      "途中のフォルダがリンク",
      [
        [".claude/skills/x", "../../mid/s"],
        ["mid", "../外/dir"],
      ],
    ],
    ["根より上へ出る", [[".claude/x", "../../shared"]]],
    ["外へ出て戻る", [[".claude/x", "../../copy/shared"]]],
    ["a/../b", [[".claude/x", "../shared/../shared"]]],
    ["末尾に空白のある ..", [[".claude/x", "../.. /外/dir"]]],
    ["行き先が無い", [[".claude/x", "../nothing"]]],
    ["名前が長すぎる", [[".claude/x", `../${"a".repeat(300)}`]]],
    ["途中がファイル", [[".claude/x", "../shared/x/SKILL.md/y"]]],
    ["自分を指す輪", [[".claude/x", "x"]]],
    [
      "2 つで輪",
      [
        [".claude/a", "b"],
        [".claude/b", "a"],
      ],
    ],
  ])("消す: %s", async (_, links) => {
    for (const [rel, target] of links) link(rel, target);
    const dropped = links.map(([rel]) => rel).filter((rel) => rel !== "mid");
    expect(await dropOutsideLinks(copy)).toEqual(dropped);
    for (const [rel] of links) expect(exists(rel)).toBe(!dropped.includes(rel));
    untouched();
  });

  test.skipIf(cannotSymlink)("消す: 絶対パスは写しの中を指していても", async () => {
    write(path.join(copy, ".claude", "shared"));
    link(".claude/x", path.join(copy, "shared"));
    link(".claude/y", "/shared");
    expect(await dropOutsideLinks(copy)).toEqual([".claude/x", ".claude/y"]);
    expect(exists("shared/x/SKILL.md")).toBe(true);
  });

  test.skipIf(cannotSymlink)("写しの中で完結するリンクと、.claude から届かないリンクは残す", async () => {
    link(".claude/skills/x", "../../shared/x");
    link(".claude/a", "b");
    link(".claude/b", "../shared/x/SKILL.md");
    link("docs/out", "../../外/file");

    expect(await dropOutsideLinks(copy)).toEqual([]);
    expect(readFileSync(path.join(copy, ".claude/skills/x/SKILL.md"), "utf8")).toBe("keep");
    expect(readFileSync(path.join(copy, ".claude/a"), "utf8")).toBe("keep");
    expect(exists("docs/out")).toBe(true);
  });

  test.skipIf(cannotSymlink)("中のリンクの行き先のフォルダでは、外へのリンクだけを消す", async () => {
    write(path.join(copy, "shared", "good.md"));
    link("shared/bad.md", "../../外/file");
    link(".claude/skills/shared", "../../shared");
    expect(await dropOutsideLinks(copy)).toEqual(["shared/bad.md"]);
    expect(exists("shared/good.md")).toBe(true);
    expect(exists(".claude/skills/shared")).toBe(true);
    untouched();
  });

  test.skipIf(cannotSymlink)("写しの根を指すリンクがあっても終わり、根の下を確かめる", async () => {
    link(".claude/all", "..");
    link("docs/out", "../../外/file");
    expect(await dropOutsideLinks(copy)).toEqual(["docs/out"]);
    untouched();
  });

  test.skipIf(cannotSymlink)("手数を使い切ったら、そのあとのリンクは中で完結していても外す", async () => {
    for (const rel of [".claude/a", ".claude/b", ".claude/c"]) link(rel, "../shared/x");
    // 1 本は 4 手
    expect((await dropOutsideLinks(copy, undefined, 5)).length).toBe(2);
    expect(exists("shared/x/SKILL.md")).toBe(true);
  });

  // macOS の realpath がたどれるのは 32 本までで、自分のたどり方は 40 本まで通す
  test.skipIf(process.platform !== "darwin")("OS がたどれないリンクは外す", async () => {
    for (let i = 1; i <= 35; i++) link(`.claude/l${i}`, i === 1 ? "../shared/x" : `l${i - 1}`);
    expect(await dropOutsideLinks(copy)).toContain(".claude/l35");
  });

  test("junction は行き先に触れずに消す", async () => {
    link(".claude/skills/x", path.join(outside, "dir"), "junction");
    expect(await dropOutsideLinks(copy)).toEqual([".claude/skills/x"]);
    expect(exists(".claude/skills/x")).toBe(false);
    untouched();
  });

  test("取り消されたら signal.reason を投げる", async () => {
    const reason = new Error("やめる");
    await expect(dropOutsideLinks(copy, AbortSignal.abort(reason))).rejects.toBe(reason);
  });
});
