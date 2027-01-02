// テストのファイルを構文で読み、PR の前と後を比べて、消えたテストと緩んだテストを見つける。
import { parseSync } from "oxc-parser";

export interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

interface Test {
  readonly path: string;
  // describe の名前からつないだ名前。同じ名前が続けば「#2」を付ける
  readonly key: string;
  // describe を除いた名前
  readonly name: string;
  readonly line: number;
  // 流れなくするか、落ちても通す指定(skip、skipIf(条件) など)
  readonly limits: string[];
  // 表(each、for)の行数。数えられなければ undefined
  readonly rows: number | undefined;
  readonly body: string;
  expects: number;
  // 中身まで比べる確かめの数
  strict: number;
}

export interface TestChange {
  readonly path: string;
  readonly line: number | undefined;
  readonly message: string;
  // 理由が無ければ落とすもの。中身が変わっただけなら false
  readonly loosened: boolean;
}

const outside = "(テストの外の補助)";

const limiting = new Set([
  "skip",
  "skipIf",
  "todo",
  "todoIf",
  "only",
  "if",
  "runIf",
  "failing",
  "fails",
  "fixme",
  "fail",
]);
const conditional = new Set(["each", "for", "skipIf", "todoIf", "if", "runIf"]);
const known = new Set([...limiting, ...conditional, "describe", "concurrent", "serial", "sequential", "parallel"]);

// 値の中身を比べないか、一部だけを見る確かめ
const loose = new Set([
  "toBeTruthy",
  "toBeFalsy",
  "toBeDefined",
  "toBeVisible",
  "toContain",
  "toHaveBeenCalled",
  "toMatch",
  "toMatchObject",
]);

// hasTests は、流せるテストがあるかを返す(補助だけの helpers.test.ts を流すと、テストが無いというエラーになる)。
export function hasTests(path: string, source: string): boolean {
  return readTests(path, source).some((test) => test.key !== outside);
}

// compareTests は、変わったテストのファイルの前と後(パス → 中身)を比べる。
export function compareTests(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): TestChange[] {
  const olds = [...before].flatMap(([path, source]) => readTests(path, source));
  const rest = new Set([...after].flatMap(([path, source]) => readTests(path, source)));
  const pairs = new Map<Test, Test>();
  // 改名と移動は消えたと数えない。下の順に、近いものから組にする。
  // 組にしたものは確かめの数を比べるので、似たテストに替えて確かめを減らしても見つかる
  const same: readonly ((a: Test, b: Test) => boolean)[] = [
    (a, b) => a.path === b.path && a.key === b.key,
    (a, b) => a.key !== outside && b.key !== outside && a.body === b.body && a.expects > 0,
    (a, b) => a.key !== outside && a.key === b.key,
    (a, b) => a.key !== outside && a.path === b.path && a.name === b.name,
    (a, b) => a.key !== outside && b.key !== outside && a.path === b.path && similar(a, b),
  ];
  for (const matches of same) {
    for (const old of olds.filter((test) => !pairs.has(test))) {
      const found = [...rest].find((test) => matches(old, test));
      if (found !== undefined) {
        pairs.set(old, found);
        rest.delete(found);
      }
    }
  }

  const changes: TestChange[] = [];
  for (const old of olds) {
    const now = pairs.get(old);
    if (now !== undefined) {
      changes.push(...comparePair(old, now));
    } else if (old.key !== outside) {
      // 消えたものは PR の後のファイルに行が無い
      changes.push({ path: old.path, line: undefined, message: `テストが消えた: ${old.key}`, loosened: true });
    }
  }
  for (const added of rest) {
    if (added.limits.includes("only")) {
      changes.push({ path: added.path, line: added.line, message: `only を足した: ${added.key}`, loosened: true });
    }
  }
  return changes;
}

function comparePair(old: Test, now: Test): TestChange[] {
  const found: string[] = [];
  const limits = now.limits.filter((limit) => !old.limits.includes(limit));
  if (limits.length > 0) {
    found.push(`${limits.join("、")} を足した`);
  }
  if (old.rows !== undefined && now.rows === undefined) {
    found.push("表の行を数えられなくなった");
  } else if (old.rows !== undefined && now.rows !== undefined && now.rows < old.rows) {
    found.push(`表の行が ${old.rows} から ${now.rows} に減った`);
  }
  if (now.expects < old.expects) {
    found.push(`expect が ${old.expects} から ${now.expects} に減った`);
  } else if (now.strict < old.strict) {
    found.push(`中身を比べる確かめが ${old.strict} から ${now.strict} に減った`);
  }
  const at = { path: now.path, line: now.line };
  if (found.length > 0) {
    return found.map((what) => ({ ...at, message: `${what}: ${now.key}`, loosened: true }));
  }
  if (old.body === now.body) {
    return [];
  }
  const what = old.name === now.name ? `中身が変わった: ${now.key}` : `名前と中身が変わった: ${old.key} → ${now.key}`;
  return [{ ...at, message: what, loosened: false }];
}

// similar は、出てくる語の 7 割以上が同じかを返す。
function similar(a: Test, b: Test): boolean {
  const words = (test: Test): string[] => test.body.match(/[\p{L}\p{N}_$]+/gu) ?? [];
  const left = words(a);
  const rest = words(b);
  const total = left.length + rest.length;
  const common = left.filter((word) => {
    const i = rest.indexOf(word);
    if (i >= 0) {
      rest.splice(i, 1);
    }
    return i >= 0;
  }).length;
  return total > 0 && (2 * common) / total >= 0.7;
}

interface Scope {
  readonly names: readonly string[];
  readonly limits: readonly string[];
  readonly rows: number | undefined;
  readonly test: Test;
}

function readTests(path: string, source: string): Test[] {
  const { program, errors } = parseSync(path, source);
  if (errors.length > 0) {
    throw new Error(`${path} を構文として読めません: ${errors[0]?.message ?? ""}`);
  }
  const text = (node: Node): string => source.slice(node.start, node.end);
  const lineAt = (offset: number): number => source.slice(0, offset).split("\n").length;
  const tables = readTables(program);
  const counts = new Map<string, number>();
  const helpers: Test = {
    path,
    key: outside,
    name: outside,
    line: 1,
    limits: [],
    rows: undefined,
    body: "",
    expects: 0,
    strict: 0,
  };
  const tests: Test[] = [helpers];

  const visit = (value: unknown, scope: Scope): void => {
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, scope));
      return;
    }
    if (!isNode(value)) {
      return;
    }
    if (value.type === "ForOfStatement") {
      visit(value["right"], scope);
      visit(value["body"], { ...scope, rows: times(scope.rows, rowsOf(value["right"], tables)) });
      return;
    }
    const chain = value.type === "CallExpression" ? chainOf(value["callee"]) : undefined;
    if (chain === undefined) {
      visitChildren(value, scope);
      return;
    }
    const args = nodes(value["arguments"]);
    const last = chain.steps.at(-1);
    if (chain.root === "expect") {
      countExpect(scope.test, chain, args);
      visitChildren(value, scope);
      return;
    }
    const registers =
      ["test", "it", "describe"].includes(chain.root) &&
      chain.steps.every((step) => known.has(step.name)) &&
      !(last !== undefined && last.args === undefined && conditional.has(last.name));
    const first = args[0];
    if (!registers) {
      visitChildren(value, scope);
      return;
    }
    const limits = chain.steps
      .filter((step) => limiting.has(step.name))
      .map((step) => (step.args === undefined ? step.name : `${step.name}(${step.args.map(text).join(", ")})`));
    if (scope.test !== helpers) {
      // Playwright の test.skip(条件) のように、テストの中で呼ぶ指定
      scope.test.limits.push(...limits);
      return;
    }
    if (first === undefined) {
      return;
    }
    const names = [...scope.names, nameOf(first, text)];
    const inner = { names, limits: [...scope.limits, ...limits], rows: rowsIn(chain, scope.rows, tables) };
    if (chain.root === "describe" || chain.steps.some((step) => step.name === "describe")) {
      args.slice(1).forEach((arg) => visit(arg, { ...inner, test: helpers }));
      return;
    }
    const name = names.join(" > ");
    const nth = (counts.get(name) ?? 0) + 1;
    counts.set(name, nth);
    const test: Test = {
      path,
      key: nth === 1 ? name : `${name} #${nth}`,
      name: names.at(-1) ?? "",
      line: lineAt(value.start),
      limits: [...inner.limits],
      rows: inner.rows,
      body: args.slice(1).map(text).join(", ").replace(/\s+/g, " "),
      expects: 0,
      strict: 0,
    };
    tests.push(test);
    args.slice(1).forEach((arg) => visit(arg, { ...inner, test }));
  };
  const visitChildren = (node: Node, scope: Scope): void => {
    Object.values(node).forEach((child) => visit(child, scope));
  };
  visit(program, { names: [], limits: [], rows: undefined, test: helpers });
  return tests;
}

interface Step {
  readonly name: string;
  readonly args: readonly Node[] | undefined;
}

interface Chain {
  readonly root: string;
  // 根を直に呼んだときの引数(expect(x) の x)
  readonly rootArgs: readonly Node[] | undefined;
  readonly steps: readonly Step[];
}

// chainOf は test.skipIf(x).each(y) のような形を、根の名前と段に分ける。
function chainOf(value: unknown): Chain | undefined {
  if (!isNode(value)) {
    return undefined;
  }
  switch (value.type) {
    case "Identifier":
      return { root: String(value["name"]), rootArgs: undefined, steps: [] };
    case "MemberExpression": {
      const object = chainOf(value["object"]);
      const property = value["property"];
      if (object === undefined || value["computed"] === true || !isNode(property)) {
        return undefined;
      }
      return { ...object, steps: [...object.steps, { name: String(property["name"]), args: undefined }] };
    }
    case "CallExpression": {
      const callee = chainOf(value["callee"]);
      const args = nodes(value["arguments"]);
      const last = callee?.steps.at(-1);
      if (callee === undefined) {
        return undefined;
      }
      return last === undefined
        ? { ...callee, rootArgs: args }
        : { ...callee, steps: [...callee.steps.slice(0, -1), { name: last.name, args }] };
    }
    default:
      return undefined;
  }
}

function countExpect(test: Test, chain: Chain, args: readonly Node[]): void {
  const last = chain.steps.at(-1);
  if (last === undefined) {
    test.expects++;
    return;
  }
  // 決まった値どうしを比べる確かめ(expect(true).toBe(true))は、いつも通る
  const constant = chain.rootArgs === undefined || chain.rootArgs[0]?.type === "Literal";
  const empty = last.name === "toThrow" && args.length === 0;
  if (!constant && !empty && !loose.has(last.name)) {
    test.strict++;
  }
}

function rowsIn(chain: Chain, outer: number | undefined, tables: ReadonlyMap<string, number>): number | undefined {
  return chain.steps
    .filter((step) => step.name === "each" || step.name === "for")
    .reduce((rows, step) => times(rows, rowsOf(step.args?.[0], tables)), outer);
}

function times(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? (b ?? a) : a * b;
}

// 名前を付けた配列とオブジェクトの行数。同じ名前が複数あれば、少ないほうを取らないよう足し合わせる
function readTables(program: unknown): Map<string, number> {
  const tables = new Map<string, number>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (isNode(value)) {
      const id = value["id"];
      const rows = value.type === "VariableDeclarator" ? rowsOf(value["init"], new Map()) : undefined;
      if (rows !== undefined && isNode(id) && id.type === "Identifier") {
        const name = String(id["name"]);
        tables.set(name, (tables.get(name) ?? 0) + rows);
      }
      Object.values(value).forEach(visit);
    }
  };
  visit(program);
  return tables;
}

function rowsOf(value: unknown, tables: ReadonlyMap<string, number>): number | undefined {
  if (!isNode(value)) {
    return undefined;
  }
  switch (value.type) {
    case "ArrayExpression":
      return nodes(value["elements"]).length;
    case "ObjectExpression":
      return nodes(value["properties"]).length;
    case "Identifier":
      return tables.get(String(value["name"]));
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "ParenthesizedExpression":
      return rowsOf(value["expression"], tables);
    case "CallExpression": {
      const chain = chainOf(value["callee"]);
      const ofObject = chain?.root === "Object" && ["entries", "keys", "values"].includes(chain.steps[0]?.name ?? "");
      return ofObject ? rowsOf(nodes(value["arguments"])[0], tables) : undefined;
    }
    default:
      return undefined;
  }
}

function nameOf(node: Node, text: (node: Node) => string): string {
  return node.type === "Literal" && typeof node["value"] === "string" ? node["value"] : text(node);
}

export function nodes(value: unknown): Node[] {
  return Array.isArray(value) ? value.filter(isNode) : [];
}

export function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}
