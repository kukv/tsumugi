import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { specifiers } from "./specifiers.test";

// 層の依存の向きを確かめる(Go の depguard に当たる)。
// - app は app と domain だけを指す(import type も含む)
// - infra は infra・domain と、app の型(import type / export type だけ)、node: のモジュール、npm のパッケージを指す
// - main の外から main を指さない
// domain の中は domain/boundary.test.ts が確かめる。
const root = path.resolve(import.meta.dir);

// rel(src からの位置。区切りは /)が指す先の層を返す。src の外は "outside"、npm や node: は "external"。
function target(rel: string, spec: string): string {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return "external";
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
  if (resolved.startsWith("../")) return "outside";
  return resolved.split("/")[0] ?? "";
}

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
        (to === "external" && !spec.startsWith("bun:"));
    }
    if (!ok) found.push(`${rel}:${line}: ${lines[line - 1]?.trim()}`);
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
      'import { spawn } from "node:child_process";',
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
