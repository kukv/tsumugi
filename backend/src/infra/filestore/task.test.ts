import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import { NotFoundError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import {
  abs,
  agentName,
  branchName,
  jsonPaths,
  newLeadTask,
  newTask,
  open,
  sessionID,
  setSession,
  setup,
  taskName,
  tempDir,
} from "./helpers.test";
import { parse } from "./schema";
import { taskRow } from "./task";

setup();

test("タスクの所属を保存して読み戻し、未分類に戻すと行から省く", async () => {
  const dir = abs(tempDir());
  const r = open(dir).tasks();
  const t = newLeadTask();
  const group = workspace.newGroupID();
  const read = () => readFileSync(path.join(dir.toString(), "state.json"), "utf8");

  await r.save(t.with({ group }));
  expect(read()).toContain(`"group": "${group.toString()}"`);
  expect((await open(dir).tasks().find(t.id)).group).toEqual(group);

  await r.update(t.id, (cur) => cur.moveTo(undefined));
  expect(read()).not.toContain('"group"');
  expect((await open(dir).tasks().find(t.id)).group).toBeUndefined();
});

// 前の版の version 1 の形(役割もタスクのブランチも無い)の見本。TS は移行を持たないので、
// 同じ前段の形(役割もタスクのブランチも無い)のまま version 2 にしたものを読む。
function soloMVP(): string {
  return jsonPaths(readFileSync(path.join(import.meta.dir, "testdata", "state-solo-mvp.json"), "utf8"));
}

describe("TestLoadSoloMVPState", () => {
  test("LoadSoloMVPState", async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "state.json"), soloMVP(), { mode: 0o600 });
    const list = await open(abs(dir)).tasks().list();
    expect(list.length).toBe(1);
    const got = list[0];
    expect(got.mode).toBe("solo");
    expect(got.agents.length).toBe(1);
    expect(got.agents[0]?.role).toBe("agent");
    expect(got.lead).toBeUndefined();
    expect(got.checkouts.length).toBe(0);
  });
});

describe("TestMigrateSoloMVPStateRoundTrip", () => {
  test("MigrateSoloMVPStateRoundTrip", async () => {
    const dir = abs(tempDir());
    writeFileSync(path.join(dir.toString(), "state.json"), soloMVP(), { mode: 0o600 });
    const list = await open(dir).tasks().list();
    expect(list.length).toBe(1);
    const solo = list[0];
    const o = agent.newLead(agent.newID(), solo.dir).withSession(sessionID("sess-o"));
    const want = task.migrateSolo(solo, o);
    await open(dir).tasks().save(want);

    const got = await open(dir).tasks().find(solo.id);
    expect(got.mode).toBe("lead");
    expect(got.isLead(o.id)).toBe(true);
    expect(got.checkouts).toEqual(want.checkouts);
    expect(got.checkouts.length).toBe(1);
    expect(got.checkouts[0]?.worktree).toEqual(solo.agents[0].worktree);
    const byOrch = await open(dir).tasks().findByAgent(o.id);
    expect(byOrch.id).toEqual(solo.id);
  });
});

describe("TestSaveWithLeadRoundTrip", () => {
  test("SaveWithLeadRoundTrip", async () => {
    const dir = abs(tempDir());
    const want = newLeadTask();
    await open(dir).tasks().save(want);
    const got = await open(dir).tasks().find(want.id);
    expect(got).toEqual(want);
    const o = got.leadIfAny();
    expect(o).toBeDefined();
    expect(o?.session()?.toString()).toBe("sess-o");
  });
});

describe("TestFindByAgentFindsLead", () => {
  test("FindByAgentFindsLead", async () => {
    const s = open(abs(tempDir()));
    await s.tasks().save(newTask());
    const want = newLeadTask();
    await s.tasks().save(want);
    const o = want.leadIfAny();
    if (o === undefined) throw new Error("リードがいない");
    const got = await s.tasks().findByAgent(o.id);
    expect(got.id).toEqual(want.id);
    expect(got.agent(o.id).name.toString()).toBe("lead");
  });
});

describe("TestUpdateIsAtomic", () => {
  test("UpdateIsAtomic", async () => {
    const dir = abs(tempDir());
    const s = open(dir);
    const tk = newLeadTask();
    await s.tasks().save(tk);
    const n = 50;
    const o = tk.leadIfAny();
    if (o === undefined) throw new Error("リードがいない");
    const members = [o.id, tk.agents[0].id];
    // 2 つの更新を並べて流す。それぞれが順に update を待ち、2 本は並んで進む。
    await Promise.all(
      members.map(async (id) => {
        for (let i = 0; i < n; i++) {
          const sid = agent.newSessionID(`${id.toString()}-${i}`);
          await s.tasks().update(tk.id, (cur) => setSession(cur, id, sid));
        }
      }),
    );
    const got = await open(dir).tasks().find(tk.id);
    for (const id of members) {
      const a = got.agent(id);
      const sid = a.session();
      expect(sid !== undefined && sid.toString()).toBe(`${id.toString()}-${n - 1}`);
    }
  });
});

describe("TestUpdateErrorWritesNothing", () => {
  test("UpdateErrorWritesNothing", async () => {
    const dir = tempDir();
    const s = open(abs(dir));
    const tk = newLeadTask();
    await s.tasks().save(tk);
    const p = path.join(dir, "state.json");
    const before = readFileSync(p);
    const boom = new Error("boom");
    await expect(
      s.tasks().update(tk.id, (cur) => {
        // Task は書き換えられないので、エージェントを消した写しを作ってから投げる
        cur.with({ agents: [] });
        throw boom;
      }),
    ).rejects.toBe(boom);
    const after = readFileSync(p);
    expect(after.equals(before)).toBe(true);
    expect(await s.tasks().find(tk.id)).toEqual(tk);
  });
});

describe("TestUpdateMissingIsNotFound", () => {
  test("UpdateMissingIsNotFound", async () => {
    const s = open(abs(tempDir()));
    const id = task.newID();
    const err = s.tasks().update(id, () => {
      throw new Error("無いタスクで fn が呼ばれた");
    });
    await expect(err).rejects.toBeInstanceOf(NotFoundError);
    await expect(err).rejects.toThrow(`見つかりません: task ${id.toString()}`);
  });
});

describe("TestTaskTitleRoundTrip", () => {
  test("TaskTitleRoundTrip", async () => {
    const dir = tempDir();
    const s = open(abs(dir));
    const untitled = newTask();
    await s.tasks().save(untitled);
    const b = readFileSync(path.join(dir, "state.json"), "utf8");
    expect(b).not.toContain(`"title"`);
    // title の無い行(今までのファイル)は「付けていない」になる
    let got = await open(abs(dir)).tasks().find(untitled.id);
    expect(got.title).toBeUndefined();

    const title = task.parseTitle("ログインの修正");
    await s.tasks().save(untitled.rename(title));
    got = await open(abs(dir)).tasks().find(untitled.id);
    expect(got.title).toEqual(title);
  });
});

describe("TestTaskBranchRoundTrip", () => {
  test("TaskBranchRoundTrip", async () => {
    const repo = open(abs(tempDir())).tasks();
    const undecided = newLeadTask().with({ agents: [], branch: undefined });
    const decided = newLeadTask().with({ branch: branchName("align-url") });
    for (const want of [undecided, decided]) {
      await repo.save(want);
      const got = await repo.find(want.id);
      expect(got.branch).toEqual(want.branch);
    }
  });
});

describe("TestCheckoutBranchRoundTrip", () => {
  test("ブランチがあれば書いて読み戻す", async () => {
    const dir = abs(tempDir());
    const tk = newLeadTask();
    const want = task.giveCheckoutBranch(tk, agentName("stratus"), branchName("fix-login"));
    await open(dir).tasks().save(want);
    expect((await open(dir).tasks().find(want.id)).checkouts).toEqual(want.checkouts);
  });

  test("ブランチが無ければ書かず、branch の無い行はゼロ値で読む", async () => {
    const dir = abs(tempDir());
    const want = newLeadTask();
    await open(dir).tasks().save(want);
    const state = JSON.parse(readFileSync(path.join(dir.toString(), "state.json"), "utf8")) as {
      tasks: { checkouts: object[] }[];
    };
    expect(state.tasks[0]?.checkouts.map((c) => "branch" in c)).toEqual([false, false]);
    const got = await open(dir).tasks().find(want.id);
    expect(got.checkouts.map((c) => c.branch === undefined)).toEqual([true, true]);
  });
});

describe("TestLegacyTaskBranch", () => {
  // branch を持たない前の版のリードのタスク(TS は移行を持たないので version 2 で読む)
  const orchestrated = (agents: string) =>
    jsonPaths(
      `{"version":2,"tasks":[{"id":"019b4a10-0000-7000-8000-000000000001","workspace":"alpha","name":"fix/login",` +
        `"dir":"/ws/alpha/tasks/fix-login","mode":"orchestrated",` +
        `"orchestrator":{"id":"019b4a10-0000-7000-8000-000000000003","role":"orchestrator","name":"orchestrator","worktree":"/ws/alpha/tasks/fix-login"},` +
        `"agents":[${agents}]}]}`,
    );
  const worker =
    `{"id":"019b4a10-0000-7000-8000-000000000002","name":"app","repo":"/ghq/github.com/example/app","repoDir":"/ghq/github.com/example/app",` +
    `"worktree":"/ws/alpha/tasks/fix-login/app","branch":"fix/login-2","base":"main"}`;
  // 4 列目は読み直したリードの名前。保存は前の名前 orchestrator でも lead で読む(ソロにはリードがいない)
  const tests: [string, () => string, string | undefined, string][] = [
    ["ソロ", soloMVP, "fix/login", ""],
    ["エージェントがいればタスク名", () => orchestrated(worker), "fix/login", "lead"],
    ["エージェントがいなければ決まっていない", () => orchestrated(""), undefined, "lead"],
  ];
  for (const [name, state, want, lead] of tests) {
    test(name, async () => {
      const dir = tempDir();
      writeFileSync(path.join(dir, "state.json"), state(), { mode: 0o600 });
      const tasks = await open(abs(dir)).tasks().list();
      expect(tasks.length).toBe(1);
      expect(tasks[0]?.branch?.toString()).toBe(want);
      const o = tasks[0]?.leadIfAny();
      expect(o !== undefined ? o.name.toString() : "").toBe(lead);
    });
  }
});

// リードとエージェントは持つ項目が違うので、入る所が逆の行は読まない。
describe("TestMisplacedRole", () => {
  const dir = "/ws/alpha/tasks/fix-login";
  const lead = `{"id":"019b4a10-0000-7000-8000-000000000003","role":"lead","name":"lead","worktree":"${dir}"}`;
  const worker =
    `{"id":"019b4a10-0000-7000-8000-000000000002","role":"agent","name":"app","repo":"/ghq/app","repoDir":"/ghq/app",` +
    `"worktree":"${dir}/app","branch":"","base":"main"}`;
  const tests: [string, string, string, string][] = [
    ["agents にリード", lead, lead, "019b4a10-0000-7000-8000-000000000003 の役割が agent ではなく lead です"],
    ["lead にエージェント", worker, worker, "019b4a10-0000-7000-8000-000000000002 の役割が lead ではなく agent です"],
  ];
  for (const [name, leadRow, agentRow, want] of tests) {
    test(`${name}の行があれば壊れている`, async () => {
      const id = "019b4a10-0000-7000-8000-000000000001";
      const body = `{"version":2,"tasks":[{"id":"${id}","workspace":"alpha","name":"fix-login","dir":"${dir}","mode":"lead","lead":${leadRow},"agents":[${agentRow}]}]}`;
      const tmp = tempDir();
      writeFileSync(path.join(tmp, "state.json"), jsonPaths(body), { mode: 0o600 });
      const tasks = open(abs(tmp)).tasks();
      expect(await tasks.list()).toEqual([]);
      expect((await tasks.unreadable()).map((u) => u.reason)).toEqual([want]);
    });
  }
});

describe("TestLegacyLeadNames", () => {
  const leadID = "019b4a10-0000-7000-8000-000000000003";
  const legacy = () =>
    JSON.parse(
      jsonPaths(
        `{"id":"019b4a10-0000-7000-8000-000000000001","workspace":"alpha","name":"fix/login",` +
          `"dir":"/ws/alpha/tasks/fix-login","mode":"orchestrated",` +
          `"orchestrator":{"id":"${leadID}","role":"orchestrator","name":"orchestrator","worktree":"/ws/alpha/tasks/fix-login"},` +
          `"agents":[]}`,
      ),
    ) as unknown;

  test("前の版の state(orchestrator のキー、役割、orchestrated)を読むとリード付きのタスクになる", async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "state.json"), JSON.stringify({ version: 2, tasks: [legacy()] }), { mode: 0o600 });
    const t = (await open(abs(dir)).tasks().list())[0];
    expect(t?.mode).toBe("lead");
    const o = t?.leadIfAny();
    expect(o !== undefined && o.id.toString()).toBe(leadID);
  });

  test("読んだタスクを保存し直すと新しい名前だけで書く", async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "state.json"), JSON.stringify({ version: 2, tasks: [legacy()] }), { mode: 0o600 });
    const repo = open(abs(dir)).tasks();
    await repo.save((await repo.list())[0]);
    const b = readFileSync(path.join(dir, "state.json"), "utf8");
    expect(b).not.toContain(`"orchestrator"`);
    expect(b).not.toContain(`"orchestrated"`);
    const row = (JSON.parse(b) as { tasks: Record<string, unknown>[] }).tasks[0];
    expect(row?.["lead"]).toMatchObject({ id: leadID, role: "lead" });
    expect(row?.["mode"]).toBe("lead");
  });

  test("lead が null なら orchestrator を読み、書くときは lead のキーにする", () => {
    const row = parse(taskRow, { id: "x", lead: null, orchestrator: { id: "y" } });
    expect(row.lead?.id).toBe("y");
    expect(Object.keys(row)).not.toContain("orchestrator");
  });
});

// 前の版は "/" だけを "-" にしたディレクトリを作っていた。名前から組み直さず、保存した場所を使う。
describe("TestTaskDirIsReadAsStored", () => {
  test("TaskDirIsReadAsStored", async () => {
    const dir = abs(tempDir());
    const tk = newTask().with({ name: taskName("fix/#12"), dir: fspathtest.abs("/w/main/tasks/fix-#12") });
    await open(dir).tasks().save(tk);
    const got = await open(dir).tasks().find(tk.id);
    expect(got.dir).toEqual(tk.dir);
  });
});

describe("TestAgentWithoutBranchRoundTrip", () => {
  test("AgentWithoutBranchRoundTrip", async () => {
    const dir = abs(tempDir());
    const base = newTask();
    const want = base.with({
      agents: [base.agents[0].with({ branch: undefined })],
      branch: undefined,
    });
    await open(dir).tasks().save(want);
    expect(await open(dir).tasks().find(want.id)).toEqual(want);
  });
});

describe("TestLegacyInTerminalAgentLoadsAsStopped", () => {
  test("LegacyInTerminalAgentLoadsAsStopped", async () => {
    // 前の版が "inTerminal": true を書いたエージェントが残っていても、読めてセッション ID が残る(再開できる)
    const dir = abs(tempDir());
    const body = jsonPaths(
      `{"version":2,"tasks":[{"id":"019b4a10-0000-7000-8000-000000000001","workspace":"alpha","name":"fix/login","branch":"fix/login",` +
        `"dir":"/ws/alpha/tasks/fix-login","mode":"solo",` +
        `"agents":[{"id":"019b4a10-0000-7000-8000-000000000002","name":"app","repo":"/ghq/github.com/example/app","repoDir":"/ghq/github.com/example/app",` +
        `"worktree":"/ws/alpha/tasks/fix-login/app","branch":"fix/login","base":"main","sessionId":"sess-a","inTerminal":true}]}]}`,
    );
    writeFileSync(dir.join("state.json").toString(), body, { mode: 0o600 });
    const taskID = task.parseID("019b4a10-0000-7000-8000-000000000001");
    const agentID = agent.parseID("019b4a10-0000-7000-8000-000000000002");

    const got = await open(dir).tasks().find(taskID);
    const sid = got.agent(agentID).session();
    expect(sid !== undefined && sid.toString()).toBe("sess-a");
  });
});

describe("TestAgentApprovalRoundTrip", () => {
  type Row = { tasks: { agents: Record<string, unknown>[] }[] };
  const stateOf = (dir: string): Row => JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")) as Row;

  test("承認待ちのエージェントは specPending: true を書き、読み戻すと承認待ち", async () => {
    const dir = abs(tempDir());
    const base = newLeadTask();
    const want = base.with({ agents: [base.agents[0].with({ approval: "pending" })] });
    await open(dir).tasks().save(want);
    expect(stateOf(dir.toString()).tasks[0]?.agents[0]?.["specPending"]).toBe(true);
    const got = await open(dir).tasks().find(want.id);
    expect(got).toEqual(want);
    expect(got.agents[0]?.approval).toBe("pending");
  });

  test("承認済みは specPending を書かず、項目の無い古い行は承認済みで読む", async () => {
    const dir = abs(tempDir());
    const want = newLeadTask();
    await open(dir).tasks().save(want);
    expect("specPending" in (stateOf(dir.toString()).tasks[0]?.agents[0] ?? {})).toBe(false);
    const got = await open(dir).tasks().find(want.id);
    expect(got.agents[0]?.approval).toBe("approved");
  });

  test("specPending: null は承認済みで読む", () => {
    expect(
      parse(taskRow, { id: "x", agents: [{ id: "y", specPending: null }] }).agents[0]?.specPending,
    ).toBeUndefined();
  });

  test("specPending が真偽値でなければ壊れたデータ", () => {
    const row = { id: "x", agents: [{ id: "y", specPending: "yes" }] };
    expect(() => parse(taskRow, row)).toThrow(Error);
    expect(() => parse(taskRow, row)).toThrow("agents.0.specPending: Invalid input: expected boolean, received string");
    expect(() => parse(taskRow, row)).not.toThrow(NotFoundError);
  });
});

test("エージェントの表示名を保存する。無い行(前の版)は付けていない", async () => {
  const dir = tempDir();
  const base = newLeadTask();
  await open(abs(dir)).tasks().save(base);
  expect((await open(abs(dir)).tasks().find(base.id)).agents[0]?.title).toBeUndefined();
  const want = base.with({ agents: [base.agents[0].with({ title: agent.newTitle("ログインの修正") })] });
  await open(abs(dir)).tasks().save(want);
  expect(await open(abs(dir)).tasks().find(want.id)).toEqual(want);
});

describe("AI とモデルとエフォートの選択", () => {
  const choice = (ai: model.AI, id: string, effort: model.Effort) =>
    new model.Choice({ ai, model: model.parseID(id), effort });
  const state = (dir: string) => readFileSync(path.join(dir, "state.json"), "utf8");

  // 前の版の state.json を作る。選択はタスクの model と effort にだけある
  async function legacy(tk: task.Task, fields: Readonly<Record<string, string>>): Promise<string> {
    const dir = tempDir();
    await open(abs(dir)).tasks().save(tk);
    const st = JSON.parse(state(dir)) as { tasks: Record<string, unknown>[] };
    expect(state(dir)).not.toMatch(/"(ai|choice|model|effort)"/);
    Object.assign(st.tasks[0] ?? {}, fields);
    writeFileSync(path.join(dir, "state.json"), JSON.stringify(st), { mode: 0o600 });
    return dir;
  }

  test.each([
    ["選んでいる", { model: "opus", effort: "high" }, choice("claude", "opus", "high")],
    ["選んでいない", {}, model.defaultChoice],
  ] as const)("前の版のタスクは、全員とこれから作るエージェントに同じ選択を写す: %s", async (_, fields, want) => {
    const tk = newLeadTask();
    const got = await open(abs(await legacy(tk, fields)))
      .tasks()
      .find(tk.id);
    expect(got.spawnChoice).toEqual(want);
    expect(got.members().length).toBeGreaterThan(1);
    for (const m of got.members()) expect(m.choice).toEqual(want);
  });

  test("前の版のソロのタスクは、付けたリードにも写す", async () => {
    const tk = newTask();
    const dir = abs(await legacy(tk, { model: "opus" }));
    const solo = await open(dir).tasks().find(tk.id);
    await open(dir)
      .tasks()
      .save(task.migrateSolo(solo, agent.newLead(agent.newID(), solo.dir)));
    const got = await open(dir).tasks().find(tk.id);
    expect(got.members().map((m) => m.choice.model?.toString())).toEqual(["opus", "opus"]);
  });

  test("メンバーとこれから作るエージェントで別々に保存する", async () => {
    const dir = abs(tempDir());
    const tk = newLeadTask();
    const [lead, first] = tk.members();
    if (lead === undefined || first === undefined) throw new Error("メンバーが足りません");
    const want = tk
      .choose(lead.id, choice("openai", "gpt", "low"))
      .choose(first.id, choice("claude", "opus", "max"))
      .chooseSpawn(choice("openai", "", "high"));
    await open(dir).tasks().save(want);
    expect(await open(dir).tasks().find(tk.id)).toEqual(want);
  });

  test("自動は spawnAuto だけを足して書き、今ある項目は既定のままにする", async () => {
    const dir = tempDir();
    const tk = newLeadTask();
    const [lead, first] = tk.members();
    if (lead === undefined || first === undefined) throw new Error("メンバーが足りません");
    const want = tk.choose(first.id, choice("openai", "gpt", "low")).chooseSpawn("auto");
    await open(abs(dir)).tasks().save(want);
    expect(await open(abs(dir)).tasks().find(tk.id)).toEqual(want);
    const st = JSON.parse(state(dir)) as { tasks: Record<string, unknown>[] };
    expect(st.tasks[0]).toMatchObject({ spawnAuto: true });
    for (const key of ["ai", "model", "effort"]) expect(st.tasks[0]).not.toHaveProperty(key);
    await open(abs(dir)).tasks().save(tk);
    expect(state(dir)).not.toContain("spawnAuto");
  });

  test("これから作るエージェント用だけを変えても、既定のままのメンバーは既定で読み戻す", async () => {
    const dir = abs(tempDir());
    const want = newLeadTask().chooseSpawn(choice("claude", "opus", "max"));
    await open(dir).tasks().save(want);
    expect(await open(dir).tasks().find(want.id)).toEqual(want);
  });
});

test("エージェントを閉じたときだけ書き、読み直しても残る", async () => {
  const dir = tempDir();
  const repo = open(abs(dir)).tasks();
  const tk = newLeadTask();
  await repo.save(tk);
  expect(readFileSync(path.join(dir, "state.json"), "utf8")).not.toContain(`"closed"`);
  const [a] = tk.agents;
  if (a === undefined) throw new Error("エージェントがいない");
  const closed = task.closeAgent(tk, a.id, new Date("2027-01-02T03:04:05.000Z"));
  await repo.save(closed);
  expect(await open(abs(dir)).tasks().find(tk.id)).toEqual(closed);
});

test("消したエージェントの名前は、あるときだけ書き、読み直しても残る", async () => {
  const dir = tempDir();
  const repo = open(abs(dir)).tasks();
  const tk = newLeadTask();
  await repo.save(tk);
  expect(readFileSync(path.join(dir, "state.json"), "utf8")).not.toContain(`"retired"`);
  const [a] = tk.agents;
  if (a === undefined) throw new Error("エージェントがいない");
  const removed = task.removeAgent(task.closeAgent(tk, a.id, new Date(0)), a.id);
  await repo.save(removed);
  expect(await open(abs(dir)).tasks().find(tk.id)).toEqual(removed);
});

describe("アーカイブの保存", () => {
  test("アーカイブしたときだけ書き、読み直しても残る", async () => {
    const dir = tempDir();
    const repo = open(abs(dir)).tasks();
    const tk = newLeadTask();
    await repo.save(tk);
    expect(readFileSync(path.join(dir, "state.json"), "utf8")).not.toContain(`"archived"`);
    // archived の無い行(今までのファイル)はアーカイブしていない
    expect((await open(abs(dir)).tasks().find(tk.id)).archived).toBe(false);

    await repo.save(tk.archive());
    expect(await open(abs(dir)).tasks().find(tk.id)).toEqual(tk.archive());
  });
});
