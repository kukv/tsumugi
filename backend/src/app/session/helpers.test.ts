// app/session のテストで共有する補助。テストは置かない。
import { afterEach } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import * as command from "../../domain/command/command";
import * as fspath from "../../domain/fspath/fspath";
import type { Maybe } from "../../domain/maybe";
import * as model from "../../domain/model/model";
import * as repo from "../../domain/repo/repo";
import type * as sandbox from "../../domain/sandbox/sandbox";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import { Recorder } from "../apptest/recorder";
import * as attachmenttest from "../attachment/attachmenttest/fake";
import { type Event, Publishers } from "../events";
import type { StartOptions } from "./cli";
import { Manager } from "./manager";
import * as sessiontest from "./sessiontest/fake";

export const now = new Date("2026-12-21T09:00:00Z");
export const specEnv = ["TSUMUGI_BIN=/app/tsumugi"];

// probeSpec は使用率を取るためだけに claude を起動するときの指定。
export const probeSpec: StartOptions = {
  cwd: fspathtest.abs("/app/support"),
  systemPrompt: "",
  choice: model.defaultChoice,
  resume: agent.zeroSessionID,
  resumeAt: "",
  pluginDir: fspath.zeroAbs,
  env: [],
  permissionMode: "",
  allowedTools: [],
  disallowedTools: [],
  readable: [],
  guard: { ok: false },
  sandbox: { ok: false },
  tools: [],
};

export type Env = {
  m: Manager;
  cli: sessiontest.Adapter;
  store: sessiontest.AgentStore;
  tl: sessiontest.Timeline;
  box: sessiontest.Outbox;
  rec: Recorder;
  cmds: sessiontest.CommandStore;
  mods: sessiontest.ModelStore;
  files: attachmenttest.Store;
  ctxs: sessiontest.ContextStore;
  applied: sessiontest.AppliedStore;
  watch: sessiontest.Watch;
  id: agent.ID;
  a: agent.Agent;
  // failSpec は以後の起動の指定の組み立てが err を投げるようにする。
  failSpec: (err: unknown) => void;
  // tick は時計を 1 秒進める(既定では now で止まっている)。
  tick: () => void;
  // setSandbox は以後の起動の指定に入れるサンドボックスの範囲を決める(既定は ok が false)。
  setSandbox: (s: Maybe<sandbox.Scope>) => void;
};

// newTask はリードとエージェント 1 体のタスクを作る。sid が空でなければセッション ID を持たせる。
export function newTask(name: string, sid: string): task.Task {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  let a = agent.newAgent(
    agent.newID(),
    agent.newName(name),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/" + name)),
    fspathtest.abs("/ghq/github.com/kukv/" + name),
    fspathtest.abs("/ws/alpha/tasks/fix-login/" + name),
    branch.newName("fix-login"),
    branch.newName("main"),
    agent.approvalApproved,
  );
  if (sid !== "") {
    a = a.withSession(agent.newSessionID(sid));
  }
  const tn = task.newName("fix-login");
  const lead = agent.newLead(agent.newID(), task.dirFor(ws, tn));
  return task.createWithLead(task.newID(), ws, tn, lead, []).with({ agents: [a] });
}

// 作った環境は、テストのあとに全部止める。
const live: Manager[] = [];

afterEach(async () => {
  const ms = live.splice(0);
  await Promise.all(ms.map((m) => m.stopAll()));
});

export function newEnv(sid: string): Env {
  return newEnvWith(newTask("tsumugi", sid));
}

// newEnvWith は tk を持つ環境を作る。id と a は tk の最初のエージェント。
// ctxs を渡すと、その保存先を使う(起動し直した Manager を作るため)。
export function newEnvWith(tk: task.Task, ctxs: sessiontest.ContextStore = new sessiontest.ContextStore()): Env {
  const watch = new sessiontest.Watch();
  const first = tk.agents[0];
  if (first === undefined) throw new Error("エージェントのいないタスクです");
  let clock = now;
  let specErr: Maybe<unknown> = { ok: false };
  let sb: Maybe<sandbox.Scope> = { ok: false };
  let messages = 0; // 発言の ID は m1 から順に付ける
  const e = {
    cli: new sessiontest.Adapter(watch),
    store: new sessiontest.AgentStore(watch, tk),
    tl: new sessiontest.Timeline(watch),
    box: new sessiontest.Outbox(watch),
    rec: new Recorder(),
    cmds: new sessiontest.CommandStore(watch),
    mods: new sessiontest.ModelStore(watch),
    files: new attachmenttest.Store(fspathtest.abs("/app/attachments")),
    ctxs,
    applied: new sessiontest.AppliedStore(),
    watch,
    id: first.id,
    a: first,
    tick: () => {
      clock = new Date(clock.getTime() + 1000);
    },
    failSpec: (err: unknown) => {
      specErr = { ok: true, value: err };
    },
    setSandbox: (s: Maybe<sandbox.Scope>) => {
      sb = s;
    },
  };
  const m = new Manager({
    cli: e.cli,
    agents: e.store,
    timeline: e.tl,
    outbox: e.box,
    // 状態の変化でも待ちを見直せるよう、発行を Watch にも知らせる
    publisher: new Publishers([e.rec, { publish: () => watch.notify() }]),
    commands: e.cmds,
    models: e.mods,
    attachments: e.files,
    applied: e.applied,
    contexts: e.ctxs,
    spec: async (t, a) => {
      if (specErr.ok) throw specErr.value;
      return {
        cwd: a.worktree,
        systemPrompt: "role",
        choice: t.choice,
        resume: agent.zeroSessionID,
        resumeAt: "",
        pluginDir: fspath.zeroAbs,
        env: specEnv,
        permissionMode: "",
        allowedTools: [],
        disallowedTools: [],
        readable: [],
        guard: { ok: false },
        sandbox: sb,
        tools: [],
      };
    },
    now: () => clock,
    newMessageID: () => `m${++messages}`,
    probe: probeSpec,
  });
  live.push(m);
  return { ...e, m };
}

// waitFor は cond が true になるまで待つ。プロセスからの記録は投げっぱなしの仕事で扱われるため。
export function waitFor(e: Env, what: string, cond: () => boolean | Promise<boolean>): Promise<void> {
  return e.watch.until(what, cond);
}

export function waitStatus(e: Env, want: agent.Status, id: agent.ID = e.id): Promise<void> {
  return waitFor(e, "status " + want, () => e.m.status(id) === want);
}

export function send(e: Env, text: string): Promise<void> {
  return e.m.send(e.id, text, []);
}

export function events(e: Env): Promise<timeline.Event[]> {
  return e.tl.list(e.id);
}

export async function permissionItem(e: Env, requestID: string): Promise<timeline.Item> {
  const items = await e.m.timeline(e.id);
  const it = items.find((it) => timeline.isItemPermission(it.kind) && it.requestID === requestID);
  if (it === undefined) throw new Error(`no permission item ${requestID}`);
  return it;
}

export async function questionItem(e: Env, requestID: string): Promise<timeline.Item> {
  const items = await e.m.timeline(e.id);
  const it = items.find((it) => timeline.isItemQuestion(it.kind) && it.requestID === requestID);
  if (it === undefined) throw new Error(`no question item ${requestID}`);
  return it;
}

// describeEvents は発行されたイベントを "event:<kind>" / "status:<status>" の列にする。
export function describeEvents(evs: readonly Event[]): string[] {
  return evs.map((ev) => {
    switch (ev.type) {
      case "AgentEventAppended":
        return "event:" + ev.event.kind;
      case "AgentStatusChanged":
        return "status:" + ev.status;
      default:
        return "unknown:" + ev.type;
    }
  });
}

export function permissionEvent(requestID: string): timeline.Event {
  return new timeline.Event({
    kind: timeline.kindPermission,
    at: now,
    requestID,
    toolName: "Bash",
    input: { command: "git push" },
  });
}

export function cancelEvent(requestID: string): timeline.Event {
  return new timeline.Event({
    kind: timeline.kindPermissionResolved,
    at: now,
    requestID,
    outcome: timeline.outcomeExpired,
  });
}

export function turnEnd(): timeline.Event {
  return new timeline.Event({ kind: timeline.kindTurnEnd, at: now });
}

// resolvedEvents は、保存した記録と発行した記録のうち、requestID の permission_resolved をそれぞれ返す。
export async function resolvedEvents(
  e: Env,
  requestID: string,
): Promise<{ saved: timeline.Event[]; published: timeline.Event[] }> {
  const saved = (await events(e)).filter((ev) => timeline.isPermissionResolved(ev.kind) && ev.requestID === requestID);
  const published: timeline.Event[] = [];
  for (const ev of e.rec.events()) {
    if (
      ev.type === "AgentEventAppended" &&
      timeline.isPermissionResolved(ev.event.kind) &&
      ev.event.requestID === requestID
    ) {
      published.push(ev.event);
    }
  }
  return { saved, published };
}

// askInput は AskUserQuestion の入力(手動の確認で届いた形)。
export const askInput = {
  questions: [
    {
      question: "好きな色は？",
      header: "色",
      multiSelect: false,
      options: [
        { label: "赤", description: "" },
        { label: "青", description: "" },
      ],
    },
  ],
};

export function questionEvent(requestID: string): timeline.Event {
  return new timeline.Event({
    kind: timeline.kindPermission,
    at: now,
    requestID,
    toolName: "AskUserQuestion",
    input: askInput,
  });
}

export function commands(...names: string[]): command.Command[] {
  return names.map((name) => new command.Command({ name, description: "", argumentHint: "" }));
}

export function waitCommands(e: Env, want: command.Command[]): Promise<void> {
  return waitFor(e, "commands", async () => {
    const got = await e.m.commands(e.id);
    return JSON.stringify(got.map((c) => c.name)) === JSON.stringify(want.map((c) => c.name));
  });
}

// fromEvent は from から届いたメッセージの記録を作る。
export function fromEvent(from: string, text: string): timeline.Event {
  return new timeline.Event({ kind: timeline.kindMessage, at: now, role: timeline.roleUser, from, text });
}

export function deliver(e: Env, ev: timeline.Event): Promise<void> {
  return e.m.deliver(e.id, ev);
}

export function queued(e: Env): Promise<timeline.Event[]> {
  return e.box.list(e.id);
}

// lose は claude と同じく、再開するセッションが無いことを知らせて終わる。
export function lose(e: Env): void {
  const p = e.cli.last();
  p.emit(new timeline.Event({ kind: timeline.kindSessionLost, at: now }));
  p.emit(new timeline.Event({ kind: timeline.kindError, at: now, text: "claude が終了しました（コード 1）" }));
  p.close();
}

export function waitStarts(e: Env, n: number): Promise<void> {
  return waitFor(e, "starts", () => e.cli.starts().length === n);
}

export async function saved(e: Env): Promise<agent.Agent> {
  const tk = await e.store.findByAgent(e.id);
  return tk.agent(e.id);
}
