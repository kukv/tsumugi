import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import * as branch from "../branch/branch";
import { ConflictError, ValidationError } from "../errors";
import * as model from "../model/model";
import * as repo from "../repo/repo";
import * as task from "../task/task";
import * as workspace from "../workspace/workspace";
import * as remote from "./remote";

// 渡さない項目に入れる目印。JSON のどこにも出てはいけない。
const mark = "HIMITSU";

const choice = new model.Choice({ ai: "claude", model: model.newID(`${mark}-model`), effort: "high" });

const abs = (name: string) => fspathtest.abs(`/${mark}/${name}`);

function member(name: string, title?: string, closed = false): agent.Agent {
  return new agent.Agent({
    id: agent.newID(),
    name: agent.newName(name),
    title: title === undefined ? undefined : agent.newTitle(title),
    repo: repo.newPath(fspathtest.path(`/${mark}-repo/app`)),
    repoDir: abs("repoDir"),
    worktree: abs("worktree"),
    branch: branch.newName(`${mark}-branch`),
    base: branch.newName(`${mark}-base`),
    session: agent.newSessionID(`${mark}-session`),
    approval: "pending",
    closed,
    choice,
  });
}

function newTask(ws: string, name: string, init: Partial<task.TaskInit> = {}): task.Task {
  return new task.Task({
    id: task.newID(),
    workspace: workspace.newName(ws),
    name: task.newName(name),
    branch: branch.newName(`${mark}-task-branch`),
    dir: abs(name),
    mode: "lead",
    lead: new agent.Lead({
      id: agent.newID(),
      worktree: abs("lead"),
      session: agent.newSessionID(`${mark}-lead`),
      choice,
    }),
    agents: [],
    checkouts: [
      {
        name: agent.newName("checkout"),
        repo: repo.newPath(fspathtest.path(`/${mark}-repo/lib`)),
        repoDir: abs("checkoutRepoDir"),
        worktree: abs("checkoutWorktree"),
        base: branch.newName(`${mark}-checkout-base`),
        branch: branch.newName(`${mark}-checkout-branch`),
      },
    ],
    spawnChoice: choice,
    ...init,
  });
}

const open = (name: string) =>
  workspace.open(workspace.newName(name), abs(name), [repo.newPath(fspathtest.path(`/${mark}-ws/r`))]);

const statusOf = (): agent.Status => "working";

function keys(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) {
    for (const x of v) keys(x, out);
  } else if (typeof v === "object" && v !== null) {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keys(x, out);
    }
  }
  return out;
}

describe("shareTasks", () => {
  const a = member("impl", "実装", true);
  const t = newTask("work", "login", { agents: [a], title: task.parseTitle("ログイン") });
  const gone = newTask("work", "old", { archived: true, title: task.parseTitle(`${mark}-archived`) });
  const other = newTask("home", "readme");
  const ws = [open("work"), open("empty"), open("home")];
  const shared = remote.shareTasks(ws, [gone, other, t], statusOf);

  test("ワークスペースの今の順に、タスクとエージェントを選んだ項目で詰める", () => {
    const lead = (x: task.Task) => ({
      id: String(x.lead?.id),
      role: "lead" as const,
      status: "working" as const,
      closed: false,
      name: "lead",
      title: "lead",
    });
    expect(shared).toEqual([
      {
        title: "work",
        tasks: [
          {
            id: t.id.toString(),
            title: "ログイン",
            agents: [
              lead(t),
              {
                id: a.id.toString(),
                role: "agent" as const,
                status: "working" as const,
                closed: true,
                name: "impl",
                title: "実装",
              },
            ],
          },
        ],
      },
      { title: "empty", tasks: [] },
      { title: "home", tasks: [{ id: other.id.toString(), title: "readme", agents: [lead(other)] }] },
    ]);
  });

  test("渡さない項目とアーカイブ済みのタスクは JSON に出ない", () => {
    const json = remote.formatTasks(shared);
    expect(json).not.toContain(mark);
    expect([...keys(JSON.parse(json))].sort()).toEqual([
      "agents",
      "closed",
      "id",
      "name",
      "role",
      "status",
      "tasks",
      "title",
    ]);
  });

  test("リポのフォルダ名は、エージェントの名前と表示名の中にだけ出る", () => {
    const folder = "himitsu-folder";
    const repoDir = fspathtest.abs(`/ghq/owner/${folder}`);
    const base = branch.newName("main");
    let planned = newTask("work", "planned", {
      checkouts: task.planCheckouts(abs("planned"), [{ repo: repo.newPath(repoDir.toString()), repoDir, base }]),
    });
    const checkout = planned.checkouts[0];
    if (checkout === undefined) throw new Error("チェックアウトが無い");
    // 2 体目は、フォルダ名に番号を付けた名前になる
    for (const touched of [false, true]) {
      const plan = task.planSpawn(planned, checkout, branch.newName("feature/x"), touched);
      expect(plan.name.toString()).toStartWith(folder);
      planned = task.addAgent(
        planned,
        agent.newAgent(
          agent.newID(),
          plan.name,
          checkout.repo,
          checkout.repoDir,
          plan.worktree,
          plan.branch,
          base,
          "approved",
        ),
      );
    }
    const sent = remote.shareTasks([open("work")], [planned], statusOf);
    const agents = sent[0]?.tasks[0]?.agents ?? [];
    expect(agents.map((x) => x.name)).toEqual(planned.members().map((m) => m.name.toString()));
    const rest = JSON.stringify(sent, (key, v: unknown) => (key === "name" || key === "title" ? undefined : v));
    expect(rest).not.toContain(folder);
  });

  test("状態は ID ごとに引き、ワークスペースの表示名を使う", () => {
    const renamed = { ...open("work"), title: workspace.newTitle("仕事用") };
    const got = remote.shareTasks([renamed], [t], (id) => (id.equals(a.id) ? "waiting" : "idle"));
    expect(got[0]?.title).toBe("仕事用");
    expect(got[0]?.tasks[0]?.agents.map((x) => x.status)).toEqual(["idle", "waiting"]);
  });
});

describe("openAgent", () => {
  const a = member("impl");
  const live = newTask("work", "live", { agents: [a] });
  const b = member("gone");
  const gone = newTask("work", "gone", { agents: [b], archived: true });
  const find = (id: string) => remote.openAgent([gone, live], id);

  test("アーカイブしていないタスクのリードとエージェントの ID を返す", () => {
    expect(find(a.id.toString())).toEqual(a.id);
    expect(find(String(live.lead?.id))).toEqual(live.lead?.id);
  });

  test("アーカイブしたタスクのメンバーと知らない ID は undefined", () => {
    for (const id of [b.id.toString(), String(gone.lead?.id), agent.newID().toString(), ""]) {
      expect(find(id)).toBeUndefined();
    }
  });
});

const sample = (agentFields: object = {}, extra: object = {}) =>
  JSON.stringify([
    {
      title: "work",
      ...extra,
      tasks: [
        {
          id: "t1",
          title: "task",
          agents: [{ id: "a1", role: "agent", status: "idle", closed: true, ...agentFields }],
        },
      ],
    },
  ]);

const firstAgent = (agentFields: object) => remote.parseTasks(sample(agentFields))[0]?.tasks[0]?.agents[0];

describe("parseTasks", () => {
  test("formatTasks の結果を読み直せる", () => {
    const shared = remote.parseTasks(sample());
    expect(remote.parseTasks(remote.formatTasks(shared))).toEqual(shared);
    expect(shared[0]?.tasks[0]?.agents[0]).toEqual({
      id: "a1",
      role: "agent",
      status: "idle",
      closed: true,
    });
  });

  test("エージェントの名前と表示名を読む。無いほうの項目は持たない", () => {
    expect(firstAgent({ name: "impl", title: "実装" })).toMatchObject({ name: "impl", title: "実装" });
    const keysOf = (fields: object) => Object.keys(firstAgent(fields) ?? {}).sort();
    const base = ["closed", "id", "role", "status"];
    expect(keysOf({})).toEqual(base);
    expect(keysOf({ name: "impl" })).toEqual([...base, "name"].sort());
    expect(keysOf({ title: "実装" })).toEqual([...base, "title"].sort());
  });

  test("知らない項目は落とす", () => {
    const got = remote.parseTasks(sample({ worktree: mark, repo: mark }, { dir: mark }));
    expect(JSON.stringify(got)).not.toContain(mark);
  });

  test("知らない状態は unknown、知らない役割は agent、closed が無ければ false にする", () => {
    expect(firstAgent({ status: "paused" })?.status).toBe("unknown");
    expect(firstAgent({ status: "constructor" })?.status).toBe("unknown");
    expect(firstAgent({ role: "reviewer" })?.role).toBe("agent");
    expect(firstAgent({ role: "lead" })?.role).toBe("lead");
    expect(firstAgent({ closed: undefined })?.closed).toBe(false);
  });

  test("名前からは見えない文字と重ねすぎた記号を除き、200 文字で切る。ID は変えない", () => {
    const dirty = `a\u202e\u200b\n${"\u0301".repeat(9)}`;
    const clean = `a${"\u0301".repeat(3)}`;
    const got = remote.parseTasks(
      JSON.stringify([
        {
          title: dirty,
          tasks: [
            {
              id: " t\u200b1",
              title: "😀".repeat(201),
              agents: [],
            },
          ],
        },
      ]),
    );
    expect(got[0]?.title).toBe(clean);
    expect(got[0]?.tasks[0]?.id).toBe(" t\u200b1");
    expect(got[0]?.tasks[0]?.title).toBe("😀".repeat(200));
    expect(firstAgent({ name: dirty, title: "😀".repeat(201) })).toMatchObject({
      name: clean,
      title: "😀".repeat(200),
    });
  });

  const many = (...counts: number[]) =>
    JSON.stringify(
      counts.map((n) => ({
        title: "work",
        tasks: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: mark, agents: [] })),
      })),
    );

  test("タスクは全部のワークスペースで 2,000 件まで。超えたら理由の分かる文で断る", () => {
    expect(remote.parseTasks(many(1500, 500)).flatMap((w) => w.tasks)).toHaveLength(2000);
    for (const text of [many(1500, 501), many(2001)]) {
      expect(() => remote.parseTasks(text)).toThrow(ConflictError);
      expect(() => remote.parseTasks(text)).toThrow(/^いまの状態ではできません: タスクが多すぎて表示できません$/);
    }
  });

  test("タスクとエージェントの ID は UTF-16 で 128 文字まで", () => {
    const longest = "a".repeat(128);
    const taskWith = (id: string) => JSON.stringify([{ title: "w", tasks: [{ id, title: "t", agents: [] }] }]);
    expect(remote.parseTasks(taskWith(longest))[0]?.tasks[0]?.id).toBe(longest);
    expect(firstAgent({ id: longest })?.id).toBe(longest);
    for (const text of [taskWith(`${longest}a`), sample({ id: `${longest}a` }), taskWith("😀".repeat(65))]) {
      expect(() => remote.parseTasks(text)).toThrow(ValidationError);
    }
  });

  test("形が違えば固定の文で断り、文と cause に中身を入れない", () => {
    const agentText = (fields: object) => sample({ extra: mark, ...fields });
    const bad = [
      mark,
      `{"${mark}":`,
      `{"title":"${mark}"}`,
      `["${mark}"]`,
      "[null]",
      `[{"title":1,"tasks":[],"x":"${mark}"}]`,
      `[{"title":"${mark}"}]`,
      `[{"title":"w","tasks":["${mark}"]}]`,
      `[{"title":"w","tasks":[{"id":"","title":"${mark}","agents":[]}]}]`,
      `[{"title":"w","tasks":[{"id":1,"title":"${mark}","agents":[]}]}]`,
      `[{"title":"w","tasks":[{"id":"t","agents":[]}]}]`,
      `[{"title":"w","tasks":[{"id":"t","title":"${mark}","agents":{}}]}]`,
      agentText({ id: "" }),
      agentText({ id: 1 }),
      agentText({ role: 1 }),
      agentText({ status: 1 }),
      agentText({ closed: mark }),
      agentText({ name: 1 }),
      agentText({ name: null }),
      agentText({ name: { x: mark } }),
      agentText({ title: [mark] }),
    ];
    for (const text of bad) {
      let caught: unknown;
      try {
        remote.parseTasks(text);
      } catch (e) {
        caught = e;
      }
      expect({ text, ok: caught instanceof ValidationError }).toEqual({ text, ok: true });
      expect((caught as Error).message).toBe("入力が正しくありません: 受け取ったタスクの一覧の形が正しくありません");
      expect((caught as Error).cause).toBeUndefined();
    }
  });
});
