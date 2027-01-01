// app/orchestration のテストで共有する補助。テストは置かない。
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import * as model from "../../domain/model/model";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as timelinetest from "../../timelinetest/timelinetest";
import type { Ask } from "../session/cli";
import { QueuedError } from "../session/errors";
import * as tasktest from "../task/tasktest/fake";
import * as orchestrationtest from "./orchestrationtest/fake";
import { type Added, Service } from "./service";
import type { SpawnInput } from "./tools";

export const now = new Date("2026-12-21T09:00:00Z");

// unasked は、ws_spawn で作業の種類も AI もモデルもエフォートも指定していない入力の分。
export const unasked: Pick<SpawnInput, "kind" | "ai" | "model" | "effort"> = {
  kind: undefined,
  ai: undefined,
  model: undefined,
  effort: undefined,
};

// allow は、利用者がいつも許可する確認。
export const allow: Ask = async () => true;

// addedOf は a のチェックアウトをタスクに足した(added が false なら、もうあった)ときの Spawner.add の結果。
export function addedOf(a: agent.Agent, added = true): Added {
  return {
    checkout: {
      name: a.name,
      repo: a.repo,
      repoDir: a.repo.dir(),
      worktree: a.worktree,
      base: a.base,
      branch: undefined,
    },
    added,
  };
}

export function newAgent(name: string): agent.Agent {
  return agent.newAgent(
    agent.newID(),
    agent.newName(name),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/" + name)),
    fspathtest.abs("/ghq/github.com/kukv/" + name),
    fspathtest.abs("/ws/alpha/tasks/fix-login/" + name),
    branch.newName("fix-login"),
    branch.newName("main"),
    "approved",
  );
}

// teamTask はリードと aurora・warden-tf のエージェントがいるタスク。
export function teamTask(): task.Task {
  return new task.Task({
    id: task.newID(),
    workspace: workspace.newName("alpha"),
    name: task.newName("fix-login"),
    dir: fspathtest.abs("/ws/alpha/tasks/fix-login"),
    mode: "lead",
    lead: agent.newLead(agent.newID(), fspathtest.abs("/ws/alpha/tasks/fix-login")),
    agents: [newAgent("aurora"), newAgent("warden-tf")],
  });
}

export function soloTask(): task.Task {
  return new task.Task({
    id: task.newID(),
    workspace: workspace.newName("alpha"),
    name: task.newName("solo"),
    dir: fspathtest.abs("/ws/alpha/tasks/solo"),
    mode: "solo",
    agents: [newAgent("tsumugi")],
  });
}

// leadOf は t のリード。いなければ投げる(テストの前提が崩れている)。
export function leadOf(t: task.Task): agent.Lead {
  const o = t.leadIfAny();
  if (o === undefined) throw new Error("リードのいないタスクです");
  return o;
}

// at は xs の i 番目。無ければ投げる(テストの前提が崩れている)。
export function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new Error(`${i} 番目がありません`);
  return x;
}

export type Env = {
  svc: Service;
  log: orchestrationtest.Log;
  spawner: orchestrationtest.Spawner;
  sessions: orchestrationtest.Sessions;
  timeline: orchestrationtest.Timeline;
  settings: tasktest.Settings;
  models: Map<model.AI, readonly model.Model[]>;
};

export function newEnv(...tasks: task.Task[]): Env {
  const log = new orchestrationtest.Log();
  const repoFake = new tasktest.Repository();
  repoFake.items = [...tasks];
  const e = {
    log,
    spawner: new orchestrationtest.Spawner(log),
    sessions: new orchestrationtest.Sessions(log),
    timeline: new orchestrationtest.Timeline(),
    settings: new tasktest.Settings(),
    models: new Map<model.AI, readonly model.Model[]>(),
  };
  const svc = new Service({
    tasks: repoFake,
    spawner: e.spawner,
    sessions: e.sessions,
    timeline: e.timeline,
    reviews: { required: async () => true },
    settings: e.settings,
    models: { last: async (ai) => e.models.get(ai) ?? [] },
    now: () => now,
  });
  return { ...e, svc };
}

// message は from・to つきの、利用者の側のメッセージの記録。
export function message(from: string | undefined, to: string | undefined, text: string): timeline.MessageEvent {
  return timelinetest.event({ kind: "message", role: "user", from, to, text, at: now });
}

// queued は Manager.deliver が「記録して溜めたが、起動か送信に失敗した」ときに投げる形のエラー。
export function queued(): QueuedError {
  return new QueuedError({ cause: new Error("起動できません") });
}

// caught は p が投げたものを返す。投げなければ投げる。
export async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("投げませんでした");
}
