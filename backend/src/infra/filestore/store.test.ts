import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import * as command from "../../domain/command/command";
import { NotFoundError } from "../../domain/errors";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as filestore from "./filestore";
import { abs, newTask, newWorkspace, open, setup, tempDir, wsName } from "./helpers.test";

setup();

describe("TestTaskRoundTrip", () => {
  test("TaskRoundTrip", async () => {
    const dir = abs(tempDir());
    const want = newTask();
    await open(dir).tasks().save(want);
    const got = await open(dir).tasks().find(want.id);
    expect(got).toEqual(want);
    expect(got.agents[0]?.session().ok).toBe(true);
    const byAgent = await open(dir)
      .tasks()
      .findByAgent((want.agents[0] as agent.Agent).id);
    expect(byAgent.id).toEqual(want.id);
  });
});

describe("TestFindMissingIsNotFound", () => {
  test("FindMissingIsNotFound", async () => {
    const s = open(abs(tempDir()));
    await expect(s.workspaces().find(wsName("none"))).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.tasks().find(task.newID())).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.tasks().findByAgent(agent.newID())).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("TestTaskDelete", () => {
  test("TaskDelete", async () => {
    const dir = abs(tempDir());
    const tk = newTask();
    const s = open(dir);
    await s.tasks().save(tk);
    await s.tasks().delete(tk.id);
    await expect(open(dir).tasks().find(tk.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await s.tasks().list()).toEqual([]);
  });
});

describe("TestWorkspaceRoundTrip", () => {
  test("WorkspaceRoundTrip", async () => {
    const dir = abs(tempDir());
    const want = newWorkspace();
    await open(dir).workspaces().save(want);
    expect(await open(dir).workspaces().find(want.name)).toEqual(want);
  });
});

describe("TestSettingsDefault", () => {
  test("SettingsDefault", async () => {
    const got = await open(abs(tempDir())).settings().load();
    expect(got).toEqual(new settings.Settings({ locations: settings.zeroLocations }));
  });
});

describe("TestImported", () => {
  test("Imported", async () => {
    const dir = abs(tempDir());
    const s = open(dir);
    expect(await s.workspaces().imported()).toBe(false);
    await s.workspaces().markImported();
    expect(await open(dir).workspaces().imported()).toBe(true);
  });
});

describe("TestSaveIsAtomic", () => {
  test("SaveIsAtomic", async () => {
    const dir = tempDir();
    const s = open(abs(dir));
    await s.tasks().save(newTask());
    await s.workspaces().save(newWorkspace());
    for (const name of readdirSync(dir)) {
      if (name !== "state.json" && name !== "events") {
        throw new Error(`余計なファイルが残った: ${name}`);
      }
    }
  });
});

describe("TestCorruptRowIsNotNotFound", () => {
  test("CorruptRowIsNotNotFound", async () => {
    const dir = tempDir();
    const tk = newTask();
    await open(abs(dir)).tasks().save(tk);
    const p = path.join(dir, "state.json");
    const b = readFileSync(p, "utf8");
    const broken = b.replace(`"fix/x"`, `"a..b"`);
    expect(broken).not.toBe(b);
    writeFileSync(p, broken, { mode: 0o600 });
    const s = open(abs(dir));
    const err = await s
      .tasks()
      .find(tk.id)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toStartWith(`state.json のタスク ${tk.id.toString()}が壊れています: `);
    await expect(s.tasks().list()).rejects.toThrow();
  });
});

describe("TestOpenBrokenStateMovesItAside", () => {
  const cases: [string, boolean, (p: string) => void][] = [
    ["壊れた JSON", false, (p) => writeFileSync(p, "{not json", { mode: 0o600 })],
    // Windows では mode で読めないファイルを作れない(0o000 は読み取り専用になるだけ)
    ["読めないファイル", process.platform === "win32", (p) => writeFileSync(p, "{}", { mode: 0o000 })],
  ];
  for (const [name, skip, prepare] of cases) {
    test.skipIf(skip)(name, async () => {
      const dir = tempDir();
      const p = path.join(dir, "state.json");
      prepare(p);

      const { store: s, warning } = filestore.open(abs(dir));
      const broken = readdirSync(dir).filter((n) => n.startsWith("state.json.broken-"));
      expect(broken.length).toBe(1);
      const aside = path.join(dir, broken[0] as string);
      expect(warning).toBe(`保存していた状態を読めなかったため、${aside} に退避して空の状態で起動しました`);
      expect(existsSync(p)).toBe(false);
      expect(await s.tasks().list()).toEqual([]);
      // 空の状態で保存し直せる
      await s.tasks().save(newTask());
    });
  }
});

describe("Review Focus", () => {
  // 3: 書いている途中でアプリが落ちても、state.json は半端な中身にならない(一時ファイルから rename する)。
  test("一時ファイルを書いたあと rename の前に失敗しても、前の中身が残る", async () => {
    const dir = tempDir();
    const p = path.join(dir, "state.json");
    let failRename = false;
    const io: filestore.FileOps = {
      writeFile: async (file, data, mode) => writeFileSync(file, data, { mode }),
      rename: async (from, to) => {
        if (failRename) throw new Error("boom");
        renameSync(from, to);
      },
    };
    const s = open(abs(dir), io);
    const kept = newTask();
    await s.tasks().save(kept);
    const before = readFileSync(p);

    failRename = true;
    const lost = newTask();
    await expect(s.tasks().save(lost)).rejects.toThrow("state.json を置き換えられません: boom");
    expect(readFileSync(p).equals(before)).toBe(true);
    expect(existsSync(`${p}.tmp`)).toBe(false);
    // 書けなかった更新は、開いている Store にも反映しない
    expect(await s.tasks().list()).toEqual([kept]);
    expect(await open(abs(dir)).tasks().list()).toEqual([kept]);
  });

  test("一時ファイルを書いている途中で失敗しても、前の中身が残る", async () => {
    const dir = tempDir();
    const p = path.join(dir, "state.json");
    let failWrite = false;
    const io: filestore.FileOps = {
      writeFile: async (file, data, mode) => {
        // 落ちる前に途中まで書けた一時ファイル
        writeFileSync(file, failWrite ? data.slice(0, data.length / 2) : data, { mode });
        if (failWrite) throw new Error("disk full");
      },
      rename: async (from, to) => renameSync(from, to),
    };
    const s = open(abs(dir), io);
    const kept = newTask();
    await s.tasks().save(kept);
    const before = readFileSync(p);

    failWrite = true;
    await expect(s.workspaces().save(newWorkspace())).rejects.toThrow("state.json を書けません: disk full");
    expect(readFileSync(p).equals(before)).toBe(true);
    const reopened = open(abs(dir));
    expect(await reopened.tasks().list()).toEqual([kept]);
    expect(await reopened.workspaces().list()).toEqual([]);
  });

  test("commands.json も rename の前に失敗すれば前の中身が残る", async () => {
    const dir = tempDir();
    let failRename = false;
    const io: filestore.FileOps = {
      writeFile: async (file, data, mode) => writeFileSync(file, data, { mode }),
      rename: async (from, to) => {
        if (failRename) throw new Error("boom");
        renameSync(from, to);
      },
    };
    const s = open(abs(dir), io);
    const kept = [new command.Command({ name: "compact", description: "", argumentHint: "" })];
    await s.commands().saveLast(kept);
    failRename = true;
    await expect(
      s.commands().saveLast([new command.Command({ name: "other", description: "", argumentHint: "" })]),
    ).rejects.toThrow("commands.json を置き換えられません: boom");
    expect(await open(abs(dir)).commands().last()).toEqual(kept);
  });

  // async のメソッドは await のところで入れ替わる。同時に保存しても、どの更新も失わない(Go の mutex に当たる)。
  test("同時に保存しても、どの更新も失わない", async () => {
    const dir = abs(tempDir());
    const s = open(dir);
    const tasks = Array.from({ length: 20 }, () => newTask());
    const id = agent.newID();
    const ev = new timeline.Event({ kind: timeline.kindMessage, at: new Date(0), role: timeline.roleUser, text: "x" });
    await Promise.all([
      ...tasks.map((t) => s.tasks().save(t)),
      s.workspaces().save(newWorkspace()),
      s.workspaces().markImported(),
      ...Array.from({ length: 5 }, () => s.outbox().push(id, ev)),
      s.settings().save(
        new settings.Settings({
          locations: settings.newLocations([fspathtest.abs("/src")], fspathtest.abs("/w")),
        }),
      ),
    ]);
    const reopened = open(dir);
    const got = await reopened.tasks().list();
    expect(got.map((t) => t.id.toString()).sort()).toEqual(tasks.map((t) => t.id.toString()).sort());
    expect((await reopened.workspaces().list()).length).toBe(1);
    expect(await reopened.workspaces().imported()).toBe(true);
    expect((await reopened.outbox().list(id)).length).toBe(5);
    expect((await reopened.settings().load()).ready()).toBe(true);
  });

  test("ひとつの保存が失敗しても、後に続く保存は流れる", async () => {
    const dir = abs(tempDir());
    const s = open(dir);
    const kept = newTask();
    const [failed, saved] = await Promise.allSettled([
      s.workspaces().delete(wsName("none")),
      s.tasks().save(kept),
    ]);
    expect(failed.status).toBe("rejected");
    expect(saved.status).toBe("fulfilled");
    expect(await open(dir).tasks().list()).toEqual([kept]);
  });

  // 4: 前の版の state.json は移行しない。NotFoundError でないエラーで止まり、ファイルはそのまま残す(黙って空で始めない)。
  test("前の版の state.json は読まずに止まる", () => {
    const dir = tempDir();
    const p = path.join(dir, "state.json");
    const body = `{"version":1,"tasks":[]}`;
    writeFileSync(p, body, { mode: 0o600 });
    let err: unknown;
    try {
      filestore.open(abs(dir));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toBe(
      `${p} は前の版(1)の形なので読めません。この版は 2 の形だけを読み、前の版からの移行はしません`,
    );
    expect(readFileSync(p, "utf8")).toBe(body);
  });

  test("JSON の型が違う state.json は壊れたものとして退避する", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "state.json"), `{"version":"2"}`, { mode: 0o600 });
    const { warning } = filestore.open(abs(dir));
    expect(warning).toStartWith("保存していた状態を読めなかったため、");
  });

  // Go は空のスライスを null と書くが、TS は [] と書く。どちらも同じに読める。
  test("書く形と、Go の null の配列を読むこと", async () => {
    const dir = tempDir();
    const p = path.join(dir, "state.json");
    await open(abs(dir)).workspaces().markImported();
    expect(readFileSync(p, "utf8")).toBe(
      `{\n  "version": 2,\n  "imported": true,\n  "settings": {\n    "repoRoots": [],\n    "workspaceRoot": ""\n  },\n  "workspaces": [],\n  "tasks": []\n}`,
    );
    writeFileSync(
      p,
      `{"version":2,"imported":true,"settings":{"repoRoots":null,"workspaceRoot":""},"workspaces":null,"tasks":null}`,
    );
    const s = open(abs(dir));
    expect(await s.workspaces().imported()).toBe(true);
    expect(await s.workspaces().list()).toEqual([]);
    expect(await s.tasks().list()).toEqual([]);
  });
});
