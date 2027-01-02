import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import { codexFiles, codexRules, install, installCodex, installFiles } from "./plugin";

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// 置き場所と manifest を一時ディレクトリの中に作る。
function setup(): { dst: fspath.Abs; manifest: fspath.Abs; dir: string } {
  const root = mkdtempSync(path.join(tmpdir(), "tsumugi-plugin-"));
  temps.push(root);
  const dir = path.join(root, "claude-plugin");
  return { dst: fspath.newAbs(dir), manifest: fspath.newAbs(path.join(root, "claude-plugin.manifest.json")), dir };
}

function read(p: string): string {
  return readFileSync(p, "utf8");
}

function readManifest(manifest: fspath.Abs): Record<string, string> {
  return JSON.parse(read(manifest.toString())) as Record<string, string>;
}

function sum(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

describe("TestInstallFresh", () => {
  test("無ければ書き、manifest に全部を記録する", () => {
    const { dst, manifest, dir } = setup();
    installFiles({ "a.json": "A1", "sub/b.md": "B1" }, dst, manifest);
    expect(read(path.join(dir, "a.json"))).toBe("A1");
    expect(read(path.join(dir, "sub", "b.md"))).toBe("B1");
    const m = readManifest(manifest);
    expect(Object.keys(m).length).toBe(2);
    expect(m["a.json"]).toBe(sum("A1"));
    expect(m["sub/b.md"]).toBe(sum("B1"));
  });
});

describe("TestInstallKeepsUserEdits", () => {
  test("利用者が書き換えたファイルは、何度入れ直しても残す", () => {
    const { dst, manifest, dir } = setup();
    installFiles({ "a.json": "A1", "b.json": "B1" }, dst, manifest);
    writeFileSync(path.join(dir, "a.json"), "user");
    installFiles({ "a.json": "A2", "b.json": "B2" }, dst, manifest);
    expect(read(path.join(dir, "a.json"))).toBe("user");
    expect(read(path.join(dir, "b.json"))).toBe("B2");
    // 編集されたファイルの manifest は前回のまま(次回も編集扱いが続く)
    installFiles({ "a.json": "A3", "b.json": "B3" }, dst, manifest);
    expect(read(path.join(dir, "a.json"))).toBe("user");
  });
});

describe("TestInstallUpdatesUntouched", () => {
  test("触っていなければ新しい中身に替える", () => {
    const { dst, manifest, dir } = setup();
    installFiles({ "a.json": "A1" }, dst, manifest);
    installFiles({ "a.json": "A2" }, dst, manifest);
    expect(read(path.join(dir, "a.json"))).toBe("A2");
    // 新しい中身を書いたあとも、触っていなければまた更新できる
    installFiles({ "a.json": "A3" }, dst, manifest);
    expect(read(path.join(dir, "a.json"))).toBe("A3");
  });
});

describe("TestInstallRecreatesDeleted", () => {
  test("消されたファイルは作り直す", () => {
    const { dst, manifest, dir } = setup();
    installFiles({ "a.json": "A1" }, dst, manifest);
    unlinkSync(path.join(dir, "a.json"));
    installFiles({ "a.json": "A1" }, dst, manifest);
    expect(read(path.join(dir, "a.json"))).toBe("A1");
  });
});

// 同梱をやめたファイル(Go 版の .mcp.json と hooks/hooks.json)の片づけ。
describe("同梱をやめたファイル", () => {
  test("前回書いた中身のままなら消し、manifest からも外す", () => {
    const { dst, manifest, dir } = setup();
    installFiles({ "a.json": "A1", "hooks/hooks.json": "H1" }, dst, manifest);
    installFiles({ "a.json": "A1" }, dst, manifest);
    expect(existsSync(path.join(dir, "hooks", "hooks.json"))).toBe(false);
    expect(readManifest(manifest)).toEqual({ "a.json": sum("A1") });
  });

  test("利用者が書き換えていれば残し、manifest の記録も残す", () => {
    const { dst, manifest, dir } = setup();
    installFiles({ "a.json": "A1", ".mcp.json": "M1" }, dst, manifest);
    writeFileSync(path.join(dir, ".mcp.json"), "user");
    installFiles({ "a.json": "A1" }, dst, manifest);
    expect(read(path.join(dir, ".mcp.json"))).toBe("user");
    expect(readManifest(manifest)[".mcp.json"]).toBe(sum("M1"));
  });

  test("もう無ければ manifest から外す", () => {
    const { dst, manifest, dir } = setup();
    installFiles({ "a.json": "A1", ".mcp.json": "M1" }, dst, manifest);
    unlinkSync(path.join(dir, ".mcp.json"));
    installFiles({ "a.json": "A1" }, dst, manifest);
    expect(readManifest(manifest)).toEqual({ "a.json": sum("A1") });
  });

  test("置き場所の外を指す manifest の名前では、ファイルを消さない", () => {
    const { dst, manifest, dir } = setup();
    const root = path.dirname(dir);
    const victim = path.join(root, "victim.txt");
    writeFileSync(victim, "V");
    const names = ["../victim.txt", victim, "a/../../victim.txt", "./../victim.txt", "..\\victim.txt", ""];
    writeFileSync(manifest.toString(), JSON.stringify(Object.fromEntries(names.map((n) => [n, sum("V")]))));
    installFiles({ "a.json": "A1" }, dst, manifest);
    expect(read(victim)).toBe("V");
    // 記録もそのまま残す
    const m = readManifest(manifest);
    for (const n of names) expect(m[n]).toBe(sum("V"));
  });

  test("Go 版が置いた、manifest どおりの .mcp.json と hooks/hooks.json を消す", () => {
    const { dst, manifest, dir } = setup();
    // Go 版は実行ファイルの場所を埋めた中身の sha256 を manifest に記録していた
    const mcp = '{"mcpServers":{"ws":{"command":"/Applications/tsumugi.app/Contents/MacOS/tsumugi","args":["mcp"]}}}';
    const hooks = '{"hooks":{"PreToolUse":[]}}';
    mkdirSync(path.join(dir, "hooks"), { recursive: true });
    writeFileSync(path.join(dir, ".mcp.json"), mcp);
    writeFileSync(path.join(dir, "hooks", "hooks.json"), hooks);
    writeFileSync(manifest.toString(), JSON.stringify({ ".mcp.json": sum(mcp), "hooks/hooks.json": sum(hooks) }));
    install(dst, manifest);
    expect(existsSync(path.join(dir, ".mcp.json"))).toBe(false);
    expect(existsSync(path.join(dir, "hooks", "hooks.json"))).toBe(false);
    expect(Object.keys(readManifest(manifest)).sort()).toEqual(bundledNames);
  });

  test("前の版が置いた、manifest どおりの skills/orchestrator/SKILL.md を消す", () => {
    const { dst, manifest, dir } = setup();
    const old = "---\nname: orchestrator\n---\n";
    mkdirSync(path.join(dir, "skills", "orchestrator"), { recursive: true });
    writeFileSync(path.join(dir, "skills", "orchestrator", "SKILL.md"), old);
    writeFileSync(manifest.toString(), JSON.stringify({ "skills/orchestrator/SKILL.md": sum(old) }));
    install(dst, manifest);
    expect(existsSync(path.join(dir, "skills", "orchestrator", "SKILL.md"))).toBe(false);
    expect(Object.keys(readManifest(manifest)).sort()).toEqual(bundledNames);
  });
});

const bundledNames = [".claude-plugin/plugin.json", "skills/agent-rules/SKILL.md", "skills/lead/SKILL.md"];

// スキルとプラグインの名乗りが置かれること(フックと MCP の JSON は同梱しない)。
describe("同梱のファイル", () => {
  test("plugin.json と 2 つのスキルを、files/ と同じ中身で置く", () => {
    const { dst, manifest, dir } = setup();
    install(dst, manifest);
    for (const f of bundledNames) {
      expect(read(path.join(dir, f))).toBe(read(path.join(import.meta.dir, "files", f)));
    }
    expect(Object.keys(readManifest(manifest)).sort()).toEqual(bundledNames);
    const meta = JSON.parse(read(path.join(dir, ".claude-plugin", "plugin.json"))) as { name: string };
    expect(meta.name).toBe("tsumugi");
  });
});

describe("installCodex", () => {
  test("スキルだけを置き、プラグインの定義は置かない", () => {
    const { dst, manifest, dir } = setup();
    installCodex(dst, manifest);
    expect(Object.keys(readManifest(manifest)).sort()).toEqual(["skills/agent-rules/SKILL.md", "skills/lead/SKILL.md"]);
    expect(read(path.join(dir, "skills", "lead", "SKILL.md"))).toContain("`$agent-rules` スキル");
  });

  test("別の PC からの写しの形を、Claude と Codex の両方のリードに伝える", () => {
    const { dst, manifest, dir } = setup();
    install(dst, manifest);
    const head = "［別の PC の利用者 → <名前>］";
    expect(read(path.join(dir, "skills", "lead", "SKILL.md"))).toContain(head);
    expect(codexFiles()["skills/lead/SKILL.md"]).toContain(head);
  });

  test("Claude Code だけの話と呼び名が残らない", () => {
    const left = Object.values(codexFiles())
      .flatMap((text) => text.split("\n"))
      .filter((line) => /Claude|CLAUDE|excludedCommands|`Agent`|tsumugi:|\b(?:Bash|Read|Grep|Edit|Write)\b/.test(line));
    expect(left).toEqual([]);
  });

  test("どの決まりも、同梱のスキルに 1 回は当たる", () => {
    const { dst, manifest, dir } = setup();
    install(dst, manifest);
    let text = ["agent-rules", "lead"].map((name) => read(path.join(dir, "skills", name, "SKILL.md"))).join("\n");
    const unused: string[] = [];
    for (const [from, to] of codexRules) {
      const next = text.replaceAll(from, () => to);
      if (next === text) unused.push(from.source);
      text = next;
    }
    expect(unused).toEqual([]);
  });
});
