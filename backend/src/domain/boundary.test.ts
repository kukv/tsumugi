import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// domain は domain の中だけを import する。例外は fspath が node:path を使うことだけ
// (Go の path/filepath に当たる)。外に依存すると domain の規則が外の都合で変わるため。
const root = path.resolve(import.meta.dir);
const allowedExternal: Record<string, readonly string[]> = {
  "node:path": ["fspath/fspath.ts"],
};

// import と export ... from の指す先を取り出す。複数行にまたがる import、
// 副作用だけの import "x"、import("x")、require("x") も拾う。
const specifierPatterns = [
  /\b(?:import|export)\s[^"';]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\b(?:import|require)\s*\(\s*["']([^"']+)["']/g,
];

function specifiers(src: string): { spec: string; line: number }[] {
  const found: { spec: string; line: number }[] = [];
  for (const pattern of specifierPatterns) {
    for (const m of src.matchAll(pattern)) {
      const at = m.index + m[0].length;
      found.push({ spec: m[1] ?? "", line: src.slice(0, at).split("\n").length });
    }
  }
  return found;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => f.split(path.sep).join("/"));
}

test("domain の本体は domain の中だけを import する", () => {
  const violations: string[] = [];
  for (const rel of sources(root)) {
    const src = readFileSync(path.join(root, rel), "utf8");
    const lines = src.split("\n");
    for (const { spec, line } of specifiers(src)) {
      if (spec.startsWith("./") || spec.startsWith("../")) {
        const resolved = path.resolve(root, path.dirname(rel), spec);
        if (resolved.startsWith(root + path.sep)) continue;
      } else if (allowedExternal[spec]?.includes(rel)) {
        continue;
      }
      violations.push(`${rel}:${line}: ${lines[line - 1]?.trim()}`);
    }
  }
  expect(violations).toEqual([]);
});

// 実行環境に固有のもの(Bun、process、globalThis を経たもの)を探す。許すのは globalThis.crypto だけ
// (UUIDv7 の乱数。Web 標準で、Bun でも Electrobun でも同じに使える)。
// Bun.x だけでなく、globalThis.Bun、const { spawn } = Bun、Bun["x"] も拾うように、名前そのものを探す。
const forbiddenGlobals = [/\bBun\b/, /\bprocess\b/, /\bglobalThis\b(?!\.crypto\b)/];

function usesForbiddenGlobal(line: string): boolean {
  return forbiddenGlobals.some((p) => p.test(line));
}

test("domain の本体は実行環境に固有の API(Bun、process)を使わない", () => {
  const violations: string[] = [];
  for (const rel of sources(root)) {
    readFileSync(path.join(root, rel), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (usesForbiddenGlobal(line)) violations.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
  }
  expect(violations).toEqual([]);
});

test("domain の本体が 1 つ以上ある(読み落としていない)", () => {
  expect(sources(root)).toContain("fspath/fspath.ts");
});

// 上の 2 つは違反が無いことしか見ないので、正規表現が壊れて何も拾わなくなっても通ってしまう。
// 見本の文字列で、拾うべきものを全部拾うことを確かめる。
describe("境界の検査の見本", () => {
  test("specifiers は import と export の書き方を全部拾う", () => {
    const src = [
      'import { a } from "one";',
      "import {",
      "  b,",
      "  c,",
      '} from "two";',
      'import * as d from "three";',
      'import type { E } from "four";',
      'import type * as f from "five";',
      'import g from "six";',
      'import "seven";',
      'export * from "eight";',
      'export { h } from "nine";',
      'export type { I } from "ten";',
      'const j = await import("eleven");',
      'const k = require("twelve");',
      "import l from 'thirteen';",
    ].join("\n");
    expect(
      specifiers(src)
        .map((s) => `${s.line}:${s.spec}`)
        .sort(),
    ).toEqual(
      [
        "1:one",
        "5:two",
        "6:three",
        "7:four",
        "8:five",
        "9:six",
        "10:seven",
        "11:eight",
        "12:nine",
        "13:ten",
        "14:eleven",
        "15:twelve",
        "16:thirteen",
      ].sort(),
    );
  });

  test("Bun と process と globalThis の使い方を拾う", () => {
    for (const line of [
      'Bun.spawnSync(["git"]);',
      'globalThis.Bun.file("x");',
      "const { spawn } = Bun;",
      'Bun["env"];',
      "const env = process.env;",
      "const { argv } = process;",
      "globalThis.process.exit(1);",
      'globalThis["Bun"];',
      "const g = globalThis;",
    ]) {
      expect({ line, found: usesForbiddenGlobal(line) }).toEqual({ line, found: true });
    }
  });

  test("globalThis.crypto と、名前の一部に Bun や process を含む語は拾わない", () => {
    for (const line of [
      "globalThis.crypto.getRandomValues(b);",
      "const Bundle = 1;",
      "const processed = true;",
      "preprocess(x);",
    ]) {
      expect({ line, found: usesForbiddenGlobal(line) }).toEqual({ line, found: false });
    }
  });
});
