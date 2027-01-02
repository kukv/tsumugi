// テスト・型検査・lint・E2E の流し方を決める設定が変わったかを見分ける。
// ここを緩めると、テストのファイルに触れずにテストを流さなくできるので、判定の仕組みとして扱う。
import { parseSync } from "oxc-parser";
import { z } from "zod";
import type { Change, Sources } from "./judge";
import { isNode, nodes } from "./tests";

// 流し方だけを書くファイル。足すか消すか、版のほかが変われば当てる
const whole =
  /^(?:(?:.*\/)?(?:tsconfig[^/]*\.json|\.oxlintrc\.jsonc?|bunfig\.toml|(?:vitest|playwright|oxlint)\.[^/]+\.[cm]?[jt]s)|backend\/hutch\.config\.ts|frontend\/src\/testing\/setup\.ts)$/;

const checks = /test|tsc|typecheck|lint|e2e|playwright|check/i;

const table = z.record(z.string(), z.unknown());

// changesChecks は、流し方が変わったかを返す。この検査の対象でないファイルは undefined。読めなければ、変わったとみなす。
export function changesChecks(change: Change, sources: Sources): boolean | undefined {
  const extract = extractorOf(change.path);
  if (extract === undefined) {
    return undefined;
  }
  const before = sources.base(change.path);
  const after = sources.head(change.path);
  if (before === undefined || after === undefined) {
    return true;
  }
  try {
    return maskVersions(extract(before)) !== maskVersions(extract(after));
  } catch {
    return true;
  }
}

// maskVersions は、版とハッシュを伏せる。点も v も無い数(timeout-minutes など)は版とみなさない。
export function maskVersions(text: string): string {
  return text
    .replace(/sha(?:256|512)-[A-Za-z0-9+/]+=*/g, "<hash>")
    .replace(/\b[0-9a-f]{40,128}\b/g, "<hash>")
    .replace(/\bv?\d+(?:\.\d+)+(?:-[0-9A-Za-z.]+)?\b|\bv\d+\b/g, "<version>");
}

function extractorOf(path: string): ((text: string) => string) | undefined {
  if (whole.test(path)) {
    return (text) => text;
  }
  if (/(?:^|\/)package\.json$/.test(path)) {
    return packageChecks;
  }
  if (path === "mise.toml") {
    return miseChecks;
  }
  return /(?:^|\/)vite\.config\.[cm]?[jt]s$/.test(path) ? viteTest : undefined;
}

// 依存と説明のほかの項目(workspaces など)と、検査に関わるスクリプト
function packageChecks(text: string): string {
  const data = table.parse(JSON.parse(text));
  const rest = without(data, ["name", "version", "description", "dependencies", "devDependencies", "scripts"]);
  return JSON.stringify([rest, onlyChecks(data["scripts"])]);
}

// 道具の版のほかの項目(env、settings など)と、検査に関わるタスク
function miseChecks(text: string): string {
  const data = table.parse(Bun.TOML.parse(text));
  return JSON.stringify([without(data, ["tools", "tasks"]), onlyChecks(data["tasks"])]);
}

function without(data: Readonly<Record<string, unknown>>, keys: readonly string[]): [string, unknown][] {
  return Object.entries(data).filter(([key]) => !keys.includes(key));
}

function onlyChecks(entries: unknown): [string, unknown][] {
  return Object.entries(table.parse(entries ?? {})).flatMap(([name, value]): [string, unknown][] => {
    const entry = table.safeParse(value);
    const run = entry.success ? { ...entry.data, description: undefined } : value;
    return checks.test(name) || checks.test(JSON.stringify(run)) ? [[name, run]] : [];
  });
}

// defineConfig に直に書いた test の中身。値だけで書かれていなければ、外で変えられるので投げる
function viteTest(text: string): string {
  const { program, errors } = parseSync("vite.config.ts", text);
  const exported = nodes(program.body).find((node) => node.type === "ExportDefaultDeclaration")?.["declaration"];
  const config = isNode(exported) && exported.type === "CallExpression" ? nodes(exported["arguments"])[0] : exported;
  const properties = isNode(config) ? nodes(config["properties"]) : [];
  const tests = properties.filter((property) => isNode(property["key"]) && property["key"]["name"] === "test");
  const value = tests[0]?.["value"];
  const direct = properties.length > 0 && properties.every((property) => property.type === "Property");
  if (errors.length > 0 || !direct || tests.length !== 1 || !isNode(value) || !isPlain(value)) {
    throw new Error("vite.config.ts の test を読めません");
  }
  return text.slice(value.start, value.end);
}

function isPlain(value: unknown): boolean {
  if (!isNode(value)) {
    return false;
  }
  switch (value.type) {
    case "Literal":
      return true;
    case "ArrayExpression":
      return nodes(value["elements"]).every(isPlain);
    case "ObjectExpression":
      return nodes(value["properties"]).every((property) => property.type === "Property" && isPlain(property["value"]));
    default:
      return false;
  }
}
