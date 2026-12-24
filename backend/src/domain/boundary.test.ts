import { expect, test } from "bun:test";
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

test("domain の本体は Bun に固有の API(Bun.*)を使わない", () => {
  const violations: string[] = [];
  for (const rel of sources(root)) {
    readFileSync(path.join(root, rel), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/\bBun\./.test(line)) violations.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
  }
  expect(violations).toEqual([]);
});

test("domain の本体が 1 つ以上ある(読み落としていない)", () => {
  expect(sources(root)).toContain("fspath/fspath.ts");
});
