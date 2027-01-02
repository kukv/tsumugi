import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import * as fspath from "../domain/fspath/fspath";
import * as workspace from "../domain/workspace/workspace";
import * as filestore from "../infra/filestore/filestore";
import type { RemoteWorkspaceView } from "../rpc/views";
import {
  boot,
  cannotListen,
  connected,
  dirs,
  memory,
  type Net,
  type PC,
  pcs,
  real,
  recording,
  repoMarker,
  type Seeded,
  seeded,
  snapshot,
  supportDir,
  title,
  wsMarker,
  wsTitle,
} from "./remotehelpers.test";

// 2 台分を compose で組み立て、つないだ相手のタスクの一覧が画面の要求で見えることを確かめる。
// 偽の Transport と、本物の Tls(127.0.0.1)の両方で流す。

const disconnected = {
  ok: false,
  error: { code: "conflict", message: "いまの状態ではできません: 相手の PC とつながっていません" },
} as const;

let logs: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    spyOn(console, m).mockImplementation(() => {}),
  );
});

afterEach(async () => {
  for (const pc of pcs.splice(0)) {
    await pc.c.shutdown.run();
    await pc.c.refreshed;
  }
  for (const s of logs) s.mockRestore();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// seeded の置き場所を持つ相手に見えるはずの一覧。
function expected(label: string, s: Seeded): RemoteWorkspaceView[] {
  return [
    {
      title: wsTitle(label),
      tasks: [
        {
          id: s.shown.id.toString(),
          title: title(label),
          agents: s.shown.members().map((m) => ({
            id: m.id.toString(),
            role: m.role,
            status: "stopped",
            closed: false,
            name: m.name.toString(),
            title: m.displayName(),
          })),
        },
      ],
    },
  ];
}

async function tasksOf(pc: PC, peerId: string): Promise<RemoteWorkspaceView[]> {
  const got = await pc.c.handlers.remoteTasks({ peerId });
  if (!got.ok) throw new Error(got.error.message);
  return got.value;
}

// act のあとに届く remoteTasksChanged のたびに取り直し、ok になった一覧を返す。
async function after(
  pc: PC,
  peerId: string,
  act: () => Promise<{ ok: boolean }>,
  ok: (v: RemoteWorkspaceView[]) => boolean,
): Promise<RemoteWorkspaceView[]> {
  let seen = pc.tasksChanged.length;
  expect((await act()).ok).toBe(true);
  let got: RemoteWorkspaceView[] = [];
  await pc.messages.until("相手のタスクの一覧の変化", async () => {
    if (pc.tasksChanged.length === seen) return false;
    expect(pc.tasksChanged.slice(seen)).toContain(peerId);
    seen = pc.tasksChanged.length;
    got = await tasksOf(pc, peerId);
    return ok(got);
  });
  return got;
}

function flows(open: () => Promise<Net>) {
  test("つなぐと両方向にタスクの一覧が見え、返り値にも送った行にもパスが出ず、ログと保存にも残らない", async () => {
    const n = await open();
    const { a, b, sa, sb, aId, bId, lines } = await connected(n);
    expect((await a.status()).peers[0]?.canListTasks).toBe(true);

    const fromA = await tasksOf(b, aId);
    const fromB = await tasksOf(a, bId);

    expect(fromA).toEqual(expected("a", sa));
    expect(fromB).toEqual(expected("b", sb));

    const wire = lines.join("\n");
    // 送った行を拾えている
    expect(wire).toContain(title("a"));
    expect(wire).toContain(title("b"));
    const paths = [wsMarker, repoMarker, ...[a, b].flatMap((pc) => [path.basename(pc.dir), path.basename(pc.keyDir)])];
    for (const text of [JSON.stringify([fromA, fromB]), wire]) {
      for (const p of paths) expect(text).not.toContain(p);
    }

    const logged = logs.flatMap((s) => s.mock.calls).map((call) => Bun.inspect(call));
    for (const line of logged) {
      for (const shared of ["秘密の表示名", "秘密の作業場"]) expect(line).not.toContain(shared);
    }
    for (const [pc, other] of [
      [a, "b"],
      [b, "a"],
    ] as const) {
      for (const text of snapshot(pc.dir).files.values()) {
        for (const shared of [title(other), wsTitle(other)]) expect(text).not.toContain(shared);
      }
    }
  });

  test("相手でタスクを作り、表示名を変え、状態が変わると、知らせが届いて取り直せる", async () => {
    const n = await open();
    const { a, b, sa, aId } = await connected(n);
    // 一覧を頼んできた相手にだけ知らせる
    await tasksOf(b, aId);
    const titles = (v: RemoteWorkspaceView[]) => v.flatMap((w) => w.tasks.map((t) => t.title));

    const created = await after(
      b,
      aId,
      () =>
        a.c.handlers.createTask({
          input: { workspace: sa.ws.name.toString(), name: "added", repos: [], groupId: "", firstMessage: "" },
        }),
      (v) => titles(v).includes("added"),
    );
    expect(titles(created)).toEqual([title("a"), "added"]);

    const renamed = await after(
      b,
      aId,
      () => a.c.handlers.renameTask({ taskId: sa.shown.id.toString(), title: "変えた名前" }),
      (v) => titles(v).includes("変えた名前"),
    );
    expect(titles(renamed)).toEqual(["変えた名前", "added"]);

    const added = renamed[0]?.tasks[1]?.agents[0];
    expect(added?.status).toBe("stopped");
    const statusOf = (v: RemoteWorkspaceView[]) => v[0]?.tasks[1]?.agents[0]?.status;
    const working = await after(
      b,
      aId,
      () => a.c.handlers.send({ agentId: added?.id ?? "", text: "直して", attachments: [] }),
      (v) => statusOf(v) === "working",
    );
    expect(statusOf(working)).toBe("working");

    const doomed = created[0]?.tasks[1]?.id ?? "";
    const closed = await after(
      b,
      aId,
      () => a.c.handlers.closeTask({ taskId: doomed }),
      (v) => !titles(v).includes("added"),
    );
    expect(titles(closed)).toEqual(["変えた名前"]);
  }, 20_000);

  test("片方を組み立て直して自動で戻ったあとも、両方向に一覧が取れる", async () => {
    const n = await open();
    const { a, b, sa, sb, aId, bId } = await connected(n);

    await b.c.shutdown.run();
    await a.until((v) => v.peers[0]?.connected === false);
    const reopened = await boot(b.dir, n.b, false, b.keyDir);
    for (const pc of [a, reopened]) await pc.until((v) => v.peers[0]?.connected === true);

    expect(await tasksOf(reopened, aId)).toEqual(expected("a", sa));
    expect(await tasksOf(a, bId)).toEqual(expected("b", sb));
  }, 30_000);

  test("切ると、相手の一覧は取れない", async () => {
    const n = await open();
    const { a, b, bId } = await connected(n);
    await tasksOf(a, bId);

    await b.c.handlers.setRemote({ on: false });
    // 覚えた相手は、切れても一覧に残る
    await a.until((v) => v.peers[0]?.connected === false);

    expect(await a.c.handlers.remoteTasks({ peerId: bId })).toEqual(disconnected);
  });
}

describe("偽の Transport", () => {
  flows(memory);

  test("オフでは相手の一覧を取れず、タスクが変わっても何も送らない", async () => {
    const n = await memory();
    const s = await seeded("a");
    const lines: string[] = [];
    const calls = [spyOn(n.a, "listen"), spyOn(n.a, "dial")];
    const a = await boot(
      s.dir,
      recording(n.a, (line) => lines.push(line)),
    );
    expect(await a.c.handlers.setRemote({ on: false })).toEqual({ ok: true, value: undefined });

    expect(await a.c.handlers.remoteTasks({ peerId: "ab".repeat(32) })).toEqual(disconnected);
    expect(await a.c.handlers.renameTask({ taskId: s.shown.id.toString(), title: "変えた名前" })).toEqual({
      ok: true,
      value: undefined,
    });

    for (const spy of calls) expect(spy).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  test("タスクの作成と削除では、手元の画面へ taskChanged を送らない", async () => {
    const n = await memory();
    const dir = supportDir(true);
    const wsDir = path.join(dir, wsMarker);
    mkdirSync(wsDir);
    const ws = workspace.open(workspace.newName("work"), fspath.newAbs(wsDir), []);
    await filestore.open(fspath.newAbs(dir)).store.workspaces().save(ws);
    const a = await boot(dir, n.a);
    const ok = async (got: Promise<{ ok: boolean }>) => expect(await got).toMatchObject({ ok: true });
    const create = async (name: string, firstMessage: string) => {
      const got = await a.c.handlers.createTask({
        input: { workspace: "work", name, repos: [], groupId: "", firstMessage },
      });
      if (!got.ok) throw new Error(got.error.message);
      return got.value.id;
    };

    const first = await create("one", "");
    const second = await create("two", "直して");
    const third = await create("three", "");
    // ワークスペースの削除は、画面がタスクを 1 つずつ閉じるか捨ててから呼ぶ
    await ok(a.c.handlers.closeTask({ taskId: first }));
    await ok(a.c.handlers.discardTask({ taskId: second }));
    await ok(a.c.handlers.closeTask({ taskId: third }));
    await ok(a.c.handlers.closeWorkspace({ name: "work", removeDir: false }));
    expect(a.sent).not.toContain("taskChanged");
  });

  test("peerId の形が違えば断り、渡した値を文に出さない", async () => {
    const n = await memory();
    const a = await boot(supportDir(true), n.a);

    expect(await a.c.handlers.remoteTasks({ peerId: "/Users/secret-value" })).toEqual({
      ok: false,
      error: { code: "validation", message: "入力が正しくありません: 指紋の形が正しくありません" },
    });
  });
});

describe.skipIf(cannotListen)("本物の Tls", () => {
  flows(real);
});
