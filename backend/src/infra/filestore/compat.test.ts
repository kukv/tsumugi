// 保存データの互換。testdata/compat/ の見本を読んで書き戻し、ファイルの中身だけを比べる。
// domain の型が変わってもこのテストと見本は変えないので、読んだ値の中身は見ずに、そのまま保存に渡す。
import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import { NotFoundError } from "../../domain/errors";
import * as filestore from "./filestore";
import { abs, jsonPaths, open, setup, tempDir } from "./helpers.test";

setup();

// 置き場所の中のファイル。キーは置き場所からの "/" 区切りのパス、値は中身。
type Files = Record<string, string>;

function filesIn(dir: string): Files {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  return Object.fromEntries(
    files.map((e) => {
      const p = path.join(e.parentPath, e.name);
      return [path.relative(dir, p).replaceAll(path.sep, "/"), readFileSync(p, "utf8")];
    }),
  );
}

// 見本を、パスを動いている OS に合わせて読む。
function fixture(name: "current" | "legacy" | "legacy-expected" | "legacy-untouched"): Files {
  const files = filesIn(path.join(import.meta.dir, "testdata", "compat", name));
  return Object.fromEntries(Object.entries(files).map(([file, text]) => [file, jsonPaths(text)]));
}

function write(files: Files): string {
  const dir = tempDir();
  for (const [file, text] of Object.entries(files)) {
    const p = path.join(dir, file);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, text, { mode: 0o600 });
  }
  return dir;
}

// 有るか無いかを返す値の中身を返す。無ければ投げる。
// 「無い」の表し方が変わってもこのファイルを変えずに済むよう、{ ok, value } と、素の値か undefined の両方を受ける。
type Present<T> = T extends { readonly ok: true; readonly value: infer V }
  ? V
  : T extends { readonly ok: false } | undefined
    ? never
    : T;

function unwrap<T>(v: T): Present<T> {
  const m: unknown = typeof v === "object" && v !== null && "ok" in v ? (v as { value?: unknown }).value : v;
  if (m === undefined) throw new Error("値が無い");
  return m as Present<T>;
}

// files を置いて開き、全部の値を読んで空の置き場所に保存し、書いたファイルを返す。
async function resave(files: Files): Promise<Files> {
  const from = open(abs(write(files)));
  const dir = tempDir();
  const to = open(abs(dir));

  // 記録と使用率はファイルの名前、溜め置きは state.json のキーがエージェントの ID
  const idsIn = (sub: string) =>
    Object.keys(files)
      .filter((f) => f.startsWith(`${sub}/`))
      .map((f) => agent.parseID(path.parse(f).name));
  const { outbox } = JSON.parse(files["state.json"] ?? "") as { outbox?: object | null };

  if (await from.workspaces().imported()) await to.workspaces().markImported();
  await to.settings().save(await from.settings().load());
  for (const w of await from.workspaces().list()) await to.workspaces().save(w);
  for (const t of await from.tasks().list()) await to.tasks().save(t);
  for (const id of Object.keys(outbox ?? {}).map(agent.parseID)) {
    for (const ev of await from.outbox().list(id)) await to.outbox().push(id, ev);
  }
  for (const id of idsIn("events")) await to.timeline().appendAll(id, await from.timeline().list(id));
  for (const id of idsIn("contexts")) await to.contexts().save(id, unwrap(await from.contexts().last(id)));
  await to.commands().saveLast("claude", await from.commands().last("claude"));
  await to.models().saveLast("claude", await from.models().last("claude"));
  // save は先頭に足すので、古いものから保存する
  for (const r of [...(await from.applied().list())].reverse()) await to.applied().save(r);

  return filesIn(dir);
}

test("今の形の見本がそろっている", () => {
  expect(Object.keys(fixture("current")).sort()).toEqual([
    "applied.json",
    "commands.json",
    "contexts/019b4a10-0000-7000-8000-000000000011.json",
    "contexts/019b4a10-0000-7000-8000-000000000012.json",
    "events/019b4a10-0000-7000-8000-000000000011.jsonl",
    "events/019b4a10-0000-7000-8000-000000000012.jsonl",
    "models.json",
    "state.json",
  ]);
});

test("今の形は、読んで書き戻しても 1 バイトも変わらない", async () => {
  const current = fixture("current");
  expect(await resave(current)).toEqual(current);
});

test("前の版の形は、読んで書き戻すと今の形になる", async () => {
  expect(await resave(fixture("legacy"))).toEqual(fixture("legacy-expected"));
});

// 触っていない行は、前の版の役割や進め方の名前のまま書く(キーと項目の順は今の形になる)。
test("前の版の state.json を開いて最初に保存したときの形", async () => {
  const dir = write(fixture("legacy"));
  await open(abs(dir)).workspaces().markImported();
  expect(filesIn(dir)["state.json"]).toBe(fixture("legacy-untouched")["state.json"]);
});

test("設定と一覧が無いか null の state.json は、空の状態として書き戻す", async () => {
  const empty = {
    version: 2,
    imported: false,
    settings: { repoRoots: [], workspaceRoot: "" },
    workspaces: [],
    tasks: [],
  };
  for (const text of [
    `{"version":2}`,
    `{"version":2,"imported":null,"settings":null,"workspaces":null,"tasks":null,"outbox":null}`,
  ]) {
    expect((await resave({ "state.json": text }))["state.json"]).toBe(JSON.stringify(empty, null, 2));
  }
});

test.each(["current", "legacy"] as const)(
  "%s はリモート接続がオフで始まり、オンにしてもほかのファイルは 1 バイトも変わらない",
  async (name) => {
    const dir = write(fixture(name));
    const before = filesIn(dir);
    const remote = open(abs(dir)).remote();
    expect(await remote.load()).toBe(false);
    await remote.save(true);
    expect(filesIn(dir)).toEqual({ ...before, "remote.json": '{"enabled":true}' });
  },
);

describe("壊れたファイルは NotFoundError でない Error にする", () => {
  const id = "019b4a10-0000-7000-8000-000000000011";
  const cutShort = (file: string) => {
    const text = fixture("current")[file];
    if (text === undefined) throw new Error(`見本が無い: ${file}`);
    return text.slice(0, -1);
  };
  const context = `contexts/${id}.json`;
  const cases: [string, string, string, (s: filestore.Store) => Promise<unknown>][] = [
    ["型の違う項目", "commands.json", `[{"name":5}]`, (s) => s.commands().last("claude")],
    ["途中で切れた JSON", "commands.json", cutShort("commands.json"), (s) => s.commands().last("claude")],
    ["型の違う項目", "models.json", `[{"id":"opus","efforts":"high"}]`, (s) => s.models().last("claude")],
    ["途中で切れた JSON", "models.json", cutShort("models.json"), (s) => s.models().last("claude")],
    ["型の違う項目", "applied.json", `[{"agent":"${id}","name":5}]`, (s) => s.applied().list()],
    ["途中で切れた JSON", "applied.json", cutShort("applied.json"), (s) => s.applied().list()],
    ["型の違う項目", context, `{"percent":"42"}`, (s) => s.contexts().last(agent.parseID(id))],
    ["途中で切れた JSON", context, cutShort(context), (s) => s.contexts().last(agent.parseID(id))],
    // 記録は、読めない行を読み飛ばす(legacy の見本にある)。行として読めても、値が正しくなければ壊れている
    [
      "保存しない種類",
      `events/${id}.jsonl`,
      `{"kind":"session_lost","at":"2026-12-20T00:00:00Z"}\n`,
      (s) => s.timeline().list(agent.parseID(id)),
    ],
    [
      "知らない話し手",
      `events/${id}.jsonl`,
      `{"kind":"message","at":"2026-12-20T00:00:00Z","role":"nobody","text":"x"}\n`,
      (s) => s.timeline().list(agent.parseID(id)),
    ],
    [
      "知らない結果",
      `events/${id}.jsonl`,
      `{"kind":"permission_resolved","at":"2026-12-20T00:00:00Z","requestId":"r1","outcome":"maybe"}\n`,
      (s) => s.timeline().list(agent.parseID(id)),
    ],
    // 溜め置きの値が正しくなくても state.json は警告なしで開き、その溜め置きを読むときだけ投げる
    [
      "溜め置きの知らない話し手",
      "state.json",
      `{"version":2,"outbox":{"${id}":[{"kind":"message","at":"2026-12-20T00:00:00Z","role":"nobody","text":"x"}]}}`,
      async (s) => {
        expect(await s.tasks().list()).toEqual([]);
        return s.outbox().list(agent.parseID(id));
      },
    ],
  ];
  for (const [name, file, text, read] of cases) {
    test(`${file} の${name}`, async () => {
      const err = await read(open(abs(write({ [file]: text })))).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(NotFoundError);
      expect((err as Error).message).toContain("壊れています: ");
    });
  }

  // state.json だけは投げず、退避して空の状態で開き、警告を返す
  for (const [name, text] of [
    ["型の違う項目", `{"version":2,"tasks":"x"}`],
    ["途中で切れた JSON", cutShort("state.json")],
  ] as const) {
    test(`state.json の${name}は、警告を返して開く`, async () => {
      const { store, warning } = filestore.open(abs(write({ "state.json": text })));
      expect(warning).toStartWith("保存していた状態を読めなかったため、");
      expect(await store.tasks().list()).toEqual([]);
    });
  }
});
