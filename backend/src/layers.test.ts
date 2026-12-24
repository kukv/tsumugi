import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { specifiers } from "./specifiers.test";

// 層の依存の向きを確かめる(Go の depguard に当たる)。
// - app は app と domain だけを指す(import type も含む)
// - infra は infra・domain と、app の型(import type / export type だけ)、node: のモジュール、npm のパッケージを指す
// - main の外から main を指さない
// - 外のコマンドは infra/proc/proc.ts の run だけで流す: child_process を import するのは proc.ts だけ、
//   app と infra の本体で Bun のプロセスの起動(Bun.spawn、Bun.spawnSync、Bun.$)を使わない、infra で "bun" を import しない
// - electrobun は main だけが使う(infra・app・domain では使わない)
// - Agent SDK(@anthropic-ai/claude-agent-sdk と、その下の入口)と zod は infra/agent/claude/ の中だけが使う
// domain の中は domain/boundary.test.ts が確かめる。
const root = path.resolve(import.meta.dir);

// rel(src からの位置。区切りは /)が指す先の層を返す。src の外は "outside"、npm や node: は "external"。
function target(rel: string, spec: string): string {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return "external";
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
  if (resolved.startsWith("../")) return "outside";
  return resolved.split("/")[0] ?? "";
}

const childProcess = ["node:child_process", "child_process"];
const procFile = "infra/proc/proc.ts";

function isElectrobun(spec: string): boolean {
  return spec === "electrobun" || spec.startsWith("electrobun/");
}

const claudeDir = "infra/agent/claude/";

// Agent SDK と zod(どちらも、その下の入口を含む)。
function isClaudeOnly(spec: string): boolean {
  return ["@anthropic-ai/claude-agent-sdk", "zod"].some((p) => spec === p || spec.startsWith(`${p}/`));
}

// Bun のプロセスの起動。Bun.spawn(...)、Bun["spawn"]、const { spawn } = Bun の形を拾う。
const bunProcess = [
  /\bBun\s*(?:\.\s*(?:spawnSync|spawn|\$)|\[\s*["'`](?:spawnSync|spawn|\$)["'`]\s*\])/,
  /\{[^}]*(?:\bspawn|\bspawnSync|\$)[^}]*\}\s*=\s*(?:globalThis\s*\.\s*)?Bun\b/,
];

// 1 つのファイルの違反を「位置:行: 文」の形で返す。
function violations(rel: string, src: string): string[] {
  const layer = rel.split("/")[0];
  const lines = src.split("\n");
  const found: string[] = [];
  for (const { spec, line, typeOnly } of specifiers(src)) {
    const to = target(rel, spec);
    let ok = true;
    if (to === "main" && layer !== "main") ok = false;
    if (layer === "app") ok = to === "app" || to === "domain";
    if (layer === "infra") {
      ok =
        to === "infra" ||
        to === "domain" ||
        (to === "app" && typeOnly) ||
        (to === "external" && spec !== "bun" && !spec.startsWith("bun:"));
    }
    if (childProcess.includes(spec) && rel !== procFile) ok = false;
    if (isElectrobun(spec) && (layer === "infra" || layer === "app" || layer === "domain")) ok = false;
    if (isClaudeOnly(spec) && !rel.startsWith(claudeDir)) ok = false;
    if (!ok) found.push(`${rel}:${line}: ${lines[line - 1]?.trim()}`);
  }
  if (layer === "app" || layer === "infra") {
    lines.forEach((l, i) => {
      if (bunProcess.some((p) => p.test(l))) found.push(`${rel}:${i + 1}: ${l.trim()}`);
    });
  }
  return found;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => f.split(path.sep).join("/"));
}

test("本体の import は層の向きを守る", () => {
  const found: string[] = [];
  for (const rel of sources(root)) {
    found.push(...violations(rel, readFileSync(path.join(root, rel), "utf8")));
  }
  expect(found).toEqual([]);
});

test("本体を読み落としていない", () => {
  expect(sources(root)).toEqual(expect.arrayContaining(["main/index.ts", "infra/proc/proc.ts", "domain/errors.ts"]));
});

// 上は違反が無いことしか見ないので、判定が壊れて何も拾わなくなっても通ってしまう。見本で確かめる。
describe("層の検査の見本", () => {
  test("app は app と domain の外を指すと拾う", () => {
    const src = [
      'import * as task from "../../domain/task/task";',
      'import type { Git } from "./git";',
      'import type { Store } from "../../infra/filestore/filestore";',
      'import { readFileSync } from "node:fs";',
      'import x from "some-package";',
      'import { y } from "../../main/window";',
    ].join("\n");
    expect(violations("app/task/service.ts", src)).toEqual([
      'app/task/service.ts:3: import type { Store } from "../../infra/filestore/filestore";',
      'app/task/service.ts:4: import { readFileSync } from "node:fs";',
      'app/task/service.ts:5: import x from "some-package";',
      'app/task/service.ts:6: import { y } from "../../main/window";',
    ]);
  });

  test("infra は app を型だけで指し、main と bun: を指すと拾う", () => {
    const src = [
      'import type * as apptask from "../../app/task/task";',
      'export type { Git } from "../../app/task/git";',
      'import { run } from "../proc/proc";',
      'import * as fspath from "../../domain/fspath/fspath";',
      'import { readFileSync } from "node:fs";',
      'import x from "some-package";',
      'import { Service } from "../../app/task/service";',
      'import { type Git } from "../../app/task/git";',
      'import { y } from "../../main/window";',
      'import { $ } from "bun:sqlite";',
      'import { z } from "../../fspathtest/fspathtest";',
    ].join("\n");
    expect(violations("infra/git/git.ts", src)).toEqual([
      'infra/git/git.ts:7: import { Service } from "../../app/task/service";',
      'infra/git/git.ts:8: import { type Git } from "../../app/task/git";',
      'infra/git/git.ts:9: import { y } from "../../main/window";',
      'infra/git/git.ts:10: import { $ } from "bun:sqlite";',
      'infra/git/git.ts:11: import { z } from "../../fspathtest/fspathtest";',
    ]);
  });

  test("child_process は proc.ts だけが import してよい", () => {
    const src = ['import { spawn } from "node:child_process";', 'const cp = require("child_process");'].join("\n");
    expect(violations("infra/proc/proc.ts", src)).toEqual([]);
    expect(violations("infra/git/git.ts", src)).toEqual([
      'infra/git/git.ts:1: import { spawn } from "node:child_process";',
      'infra/git/git.ts:2: const cp = require("child_process");',
    ]);
    expect(violations("main/index.ts", src)).toEqual([
      'main/index.ts:1: import { spawn } from "node:child_process";',
      'main/index.ts:2: const cp = require("child_process");',
    ]);
  });

  test("Agent SDK と zod は infra/agent/claude/ の外で拾い、中では拾わない", () => {
    const src = [
      'import { query } from "@anthropic-ai/claude-agent-sdk";',
      'import type { SpawnedProcess } from "@anthropic-ai/claude-agent-sdk/core";',
      'import { z } from "zod";',
      'import * as zv4 from "zod/v4";',
      'import x from "@anthropic-ai/claude-agent-sdk-other";',
      'import y from "zodiac";',
    ].join("\n");
    for (const rel of ["infra/agent/claude/adapter.ts", "infra/agent/claude/mcp/server.ts"]) {
      expect(violations(rel, src)).toEqual([]);
    }
    for (const rel of ["infra/proc/proc.ts", "infra/agent/other.ts", "infra/agent/claudex/a.ts", "main/index.ts"]) {
      expect(violations(rel, src)).toEqual([
        `${rel}:1: import { query } from "@anthropic-ai/claude-agent-sdk";`,
        `${rel}:2: import type { SpawnedProcess } from "@anthropic-ai/claude-agent-sdk/core";`,
        `${rel}:3: import { z } from "zod";`,
        `${rel}:4: import * as zv4 from "zod/v4";`,
      ]);
    }
    // app と domain は npm をそもそも指せない(型だけの import も)
    expect(violations("app/session/cli.ts", 'import type { Options } from "@anthropic-ai/claude-agent-sdk";')).toEqual([
      'app/session/cli.ts:1: import type { Options } from "@anthropic-ai/claude-agent-sdk";',
    ]);
    expect(violations("domain/guard/guard.ts", 'import { z } from "zod";')).toEqual(['domain/guard/guard.ts:1: import { z } from "zod";']);
  });

  test("electrobun は infra・app・domain で拾い、main では拾わない", () => {
    const src = ['import { BrowserWindow } from "electrobun/main";', 'import Electrobun from "electrobun";'].join("\n");
    for (const rel of ["infra/git/git.ts", "app/task/service.ts", "domain/task/task.ts"]) {
      expect(violations(rel, src)).toEqual([
        `${rel}:1: import { BrowserWindow } from "electrobun/main";`,
        `${rel}:2: import Electrobun from "electrobun";`,
      ]);
    }
    expect(violations("main/index.ts", src)).toEqual([]);
  });

  test("app と infra で Bun のプロセスの起動を拾い、名前の似たものは拾わない", () => {
    const src = [
      'Bun.spawn(["git"]);',
      'Bun.spawnSync(["git"]);',
      "await Bun.$`git status`;",
      'Bun["spawn"](["git"]);',
      "const { spawn } = Bun;",
      "const { $ } = globalThis.Bun;",
      'import { $ } from "bun";',
      'const f = Bun.file("x");',
      "const respawn = 1;",
      'run("git", ["spawn"]);',
    ].join("\n");
    expect(violations("infra/git/git.ts", src)).toEqual([
      'infra/git/git.ts:7: import { $ } from "bun";',
      'infra/git/git.ts:1: Bun.spawn(["git"]);',
      'infra/git/git.ts:2: Bun.spawnSync(["git"]);',
      "infra/git/git.ts:3: await Bun.$`git status`;",
      'infra/git/git.ts:4: Bun["spawn"](["git"]);',
      "infra/git/git.ts:5: const { spawn } = Bun;",
      "infra/git/git.ts:6: const { $ } = globalThis.Bun;",
    ]);
    expect(violations("app/task/service.ts", "Bun.spawn([]);")).toEqual(["app/task/service.ts:1: Bun.spawn([]);"]);
    expect(violations("main/index.ts", "Bun.spawn([]);")).toEqual([]);
  });

  test("main の外から main を指すと拾い、main の中は何を指してもよい", () => {
    expect(violations("fspathtest/fspathtest.ts", 'import { w } from "../main/window";')).toEqual([
      'fspathtest/fspathtest.ts:1: import { w } from "../main/window";',
    ]);
    expect(
      violations(
        "main/index.ts",
        ['import { w } from "./window";', 'import { BrowserWindow } from "electrobun/main";', 'import * as git from "../infra/git/git";'].join("\n"),
      ),
    ).toEqual([]);
  });
});
