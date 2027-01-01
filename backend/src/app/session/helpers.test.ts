// app/session のテストで共有する補助。テストは置かない。
import { afterEach } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import * as command from "../../domain/command/command";
import * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as repo from "../../domain/repo/repo";
import type * as sandbox from "../../domain/sandbox/sandbox";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as timelinetest from "../../timelinetest/timelinetest";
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
  resume: undefined,
  resumeAt: "",
  configRoot: undefined,
  pluginDir: fspath.zeroAbs,
  env: [],
  permissionMode: "",
  allowedTools: [],
  disallowedTools: [],
  readable: [],
  hidden: [],
  guard: undefined,
  sandbox: undefined,
  tools: [],
};

// codexProbeSpec は probeSpec の Codex のもの。
export const codexProbeSpec: StartOptions = { ...probeSpec, pluginDir: fspathtest.abs("/app/support/codex-plugin") };

export type Env = {
  m: Manager;
  cli: sessiontest.Adapter;
  codex: sessiontest.Adapter;
  store: sessiontest.AgentStore;
  tl: sessiontest.Timeline;
  box: sessiontest.Outbox;
  rec: Recorder;
  cmds: sessiontest.CommandStore;
  mods: sessiontest.ModelStore;
  files: attachmenttest.Store;
  ctxs: sessiontest.ContextStore;
  applied: sessiontest.AppliedStore;
  roots: sessiontest.ConfigRoots;
  watch: sessiontest.Watch;
  id: agent.ID;
  a: agent.Member;
  // setAI は AI の設定を変える(既定は何も変えていない設定)。
  setAI: (ai: settings.AISettings) => void;
  // failSpec は以後の起動の指定の組み立てが err を投げるようにする。
  failSpec: (err: unknown) => void;
  // tick は時計を 1 秒進める(既定では now で止まっている)。
  tick: () => void;
  // setSandbox は以後の起動の指定に入れるサンドボックスの範囲を決める(既定は undefined)。
  setSandbox: (s: sandbox.Scope | undefined) => void;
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
    "approved",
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
  let specErr: unknown;
  let sb: sandbox.Scope | undefined;
  let messages = 0; // 発言の ID は m1 から順に付ける
  let saved = new settings.Settings({ locations: undefined });
  const e = {
    setAI: (ai: settings.AISettings) => {
      saved = new settings.Settings({ locations: undefined, ai });
    },
    cli: new sessiontest.Adapter(watch),
    codex: new sessiontest.Adapter(watch, "openai"),
    store: new sessiontest.AgentStore(watch, tk),
    tl: new sessiontest.Timeline(watch),
    box: new sessiontest.Outbox(watch),
    rec: new Recorder(),
    cmds: new sessiontest.CommandStore(watch),
    mods: new sessiontest.ModelStore(watch),
    files: new attachmenttest.Store(fspathtest.abs("/app/attachments")),
    ctxs,
    applied: new sessiontest.AppliedStore(),
    roots: new sessiontest.ConfigRoots(),
    watch,
    id: first.id,
    a: first,
    tick: () => {
      clock = new Date(clock.getTime() + 1000);
    },
    failSpec: (err: unknown) => {
      specErr = err;
    },
    setSandbox: (s: sandbox.Scope | undefined) => {
      sb = s;
    },
  };
  const m = new Manager({
    clis: { claude: e.cli, openai: e.codex },
    agents: e.store,
    settings: { load: async () => saved },
    timeline: e.tl,
    outbox: e.box,
    // 状態の変化でも待ちを見直せるよう、発行を Watch にも知らせる
    publisher: new Publishers([e.rec, { publish: () => watch.notify() }]),
    commands: e.cmds,
    models: e.mods,
    attachments: e.files,
    applied: e.applied,
    contexts: e.ctxs,
    configRoots: e.roots,
    spec: async (_, a) => {
      e.roots.calls.push(`spec ${a.id.toString()}`);
      if (specErr !== undefined) throw specErr;
      return {
        cwd: a.worktree,
        systemPrompt: "role",
        choice: a.choice,
        resume: undefined,
        resumeAt: "",
        configRoot: undefined,
        pluginDir: fspath.zeroAbs,
        env: specEnv,
        permissionMode: "",
        allowedTools: [],
        disallowedTools: [],
        readable: [],
        hidden: [],
        guard: undefined,
        sandbox: sb,
        tools: [],
      };
    },
    now: () => clock,
    newMessageID: () => `m${++messages}`,
    probes: { claude: probeSpec, openai: codexProbeSpec },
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

export async function events(e: Env): Promise<timelinetest.Open<timeline.Event>[]> {
  return timelinetest.open(await e.tl.list(e.id));
}

export async function permissionItem(e: Env, requestID: string): Promise<timelinetest.Open<timeline.Item>> {
  const items = timelinetest.open(await e.m.timeline(e.id));
  const it = items.find((it) => it.kind === "permission" && it.requestID === requestID);
  if (it === undefined) throw new Error(`no permission item ${requestID}`);
  return it;
}

export async function questionItem(e: Env, requestID: string): Promise<timelinetest.Open<timeline.Item>> {
  const items = timelinetest.open(await e.m.timeline(e.id));
  const it = items.find((it) => it.kind === "question" && it.requestID === requestID);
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
  return timelinetest.event({
    kind: "permission_request",
    at: now,
    requestID,
    toolName: "Bash",
    input: { command: "git push" },
  });
}

export function cancelEvent(requestID: string): timeline.Event {
  return timelinetest.event({
    kind: "permission_resolved",
    at: now,
    requestID,
    outcome: "expired",
  });
}

export function turnEnd(): timeline.Event {
  return timelinetest.event({ kind: "turn_end", at: now });
}

// resolvedEvents は、保存した記録と発行した記録のうち、requestID の permission_resolved をそれぞれ返す。
export async function resolvedEvents(
  e: Env,
  requestID: string,
): Promise<{ saved: timeline.PermissionResolvedEvent[]; published: timeline.PermissionResolvedEvent[] }> {
  const saved = (await events(e))
    .filter((ev) => ev.kind === "permission_resolved")
    .filter((ev) => ev.requestID === requestID);
  const published: timeline.PermissionResolvedEvent[] = [];
  for (const ev of e.rec.events()) {
    if (
      ev.type === "AgentEventAppended" &&
      ev.event.kind === "permission_resolved" &&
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
  return timelinetest.event({
    kind: "permission_request",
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
export function fromEvent(from: string, text: string): timeline.MessageEvent {
  return timelinetest.event({ kind: "message", at: now, role: "user", from, text });
}

export function deliver(e: Env, ev: timeline.MessageEvent): Promise<void> {
  return e.m.deliver(e.id, ev);
}

export function queued(e: Env): Promise<timeline.MessageEvent[]> {
  return e.box.list(e.id);
}

// lose は claude と同じく、再開するセッションが無いことを知らせて終わる。
export function lose(e: Env): void {
  const p = e.cli.last();
  p.emit(timelinetest.event({ kind: "session_lost", at: now }));
  p.emit(timelinetest.event({ kind: "error", at: now, text: "claude が終了しました（コード 1）" }));
  p.close();
}

export function waitStarts(e: Env, n: number): Promise<void> {
  return waitFor(e, "starts", () => e.cli.starts().length === n);
}

export async function saved(e: Env): Promise<agent.Member> {
  const tk = await e.store.findByAgent(e.id);
  return tk.agent(e.id);
}
