import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NotFoundError } from "../domain/errors";
import * as fspath from "../domain/fspath/fspath";
import { toolCacheDir } from "../infra/config/config";
import { Settings } from "../infra/git/hostplace";
import { composeCore } from "./core";
import { fakeSystem, leadTask } from "./helpers.test";
import { composeHostGit, hostWritable, settingsOf } from "./hostgit";

const usable = process.platform !== "win32";
let root: string;

describe.skipIf(!usable)("composeHostGit", () => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-main-")));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("エージェントごとに置き場が違い、だれの置き場も専用のキャッシュの下に無い", async () => {
    const { tk, o, a } = leadTask();
    const tasks = {
      list: async () => [tk],
      findByAgent: async () => {
        throw new NotFoundError("x");
      },
    };
    const support = path.join(root, "support");
    const { signing } = composeHostGit(fspath.newAbs(support), tasks);
    try {
      const got = [await signing.prepare(o.id.toString()), await signing.prepare(a.id.toString())];
      const dirs = got.map((r) => r.requests.toString());
      expect(new Set(dirs).size).toBe(2);
      for (const d of dirs) {
        expect(d).toStartWith(support + path.sep);
        expect(d.startsWith(toolCacheDir().toString())).toBe(false);
      }
    } finally {
      await signing.close();
    }
  });

  test("署名の要求の置き場にあるファイルを、設定として取り込んでいれば断る", async () => {
    const { tk, o } = leadTask();
    const tasks = { list: async () => [tk], findByAgent: async () => tk.with({ agents: [], checkouts: [] }) };
    const support = path.join(root, "support");
    const config = path.join(root, "gitconfig");
    const { signing } = composeHostGit(fspath.newAbs(support), tasks);
    const before = process.env["GIT_CONFIG_GLOBAL"];
    process.env["GIT_CONFIG_GLOBAL"] = config;
    try {
      const { requests } = await signing.prepare(o.id.toString());
      // 一時フォルダはテストの置き場そのものなので外す
      const writable = hostWritable(fspath.newAbs(support)).filter((d) => d.startsWith(support));
      const of = settingsOf(tasks, { settings: async () => new Settings([]) }, writable);
      writeFileSync(config, "[a]\n\tb = c\n");
      expect((await of(o.id.toString(), "")).get("a.b")).toBe("c");
      writeFileSync(config, `[include]\n\tpath = ${requests.toString()}/x\n`);
      await expect(of(o.id.toString(), "")).rejects.toThrow("エージェントの書ける場所");
    } finally {
      if (before === undefined) delete process.env["GIT_CONFIG_GLOBAL"];
      else process.env["GIT_CONFIG_GLOBAL"] = before;
      await signing.close();
    }
  });

  test("署名の設定は、エージェントは担当の、リードは作業の場所を含む自分の worktree で読む", async () => {
    const { tk, o, a } = leadTask();
    const [aurora, warden] = tk.checkouts;
    if (aurora === undefined || warden === undefined) throw new Error("checkout がありません");
    const lead = tk.with({ agents: [] });
    const read: string[] = [];
    const git = {
      settings: async (p: { worktree: fspath.Abs }) => {
        read.push(p.worktree.base());
        return new Settings([]);
      },
    };
    const of = (t: typeof tk) => settingsOf({ list: async () => [t], findByAgent: async () => t }, git, []);
    await of(tk)(a.id.toString(), warden.worktree.toString());
    await of(lead)(o.id.toString(), warden.worktree.join("sub").toString());
    await of(lead)(o.id.toString(), "/ほか");
    // エージェントに渡した worktree は、リードの持ち場ではない
    await of(tk)(o.id.toString(), aurora.worktree.toString());
    expect(read).toEqual(["aurora", "warden-tf", "aurora", "warden-tf"]);
  });

  test("hostGit でない PC では、置き場を作らない", async () => {
    const support = path.join(root, "support");
    mkdirSync(support);
    writeFileSync(path.join(support, "x"), "");
    const { sys } = fakeSystem(support);
    const core = await composeCore(sys);
    await core.refreshed;
    await core.shutdown.run();
    const { existsSync } = await import("node:fs");
    expect(existsSync(path.join(support, "signing"))).toBe(false);
  });
});
