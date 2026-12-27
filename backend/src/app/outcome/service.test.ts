import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as outcome from "../../domain/outcome/outcome";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import { QueuedError } from "../session/errors";
import * as outcometest from "./outcometest/fake";
import { type Sessions, Service, type Tasks } from "./service";

const hour = 60 * 60 * 1000;

// Tasks のフェイク(ここで要るのは findByAgent だけ)。
class FakeTasks implements Tasks {
  private readonly items: readonly task.Task[];

  constructor(items: readonly task.Task[]) {
    this.items = items;
  }

  async findByAgent(id: agent.ID): Promise<task.Task> {
    const t = this.items.find((it) => it.members().some((a) => a.id.equals(id)));
    if (t === undefined) throw new NotFoundError(`agent ${id.toString()}`);
    return t;
  }
}

// Sessions のフェイク。届けたものを残し、err があれば記録したあとで投げる。
class FakeSessions implements Sessions {
  readonly delivered: { id: agent.ID; ev: timeline.Event }[] = [];
  err: unknown;

  async deliver(id: agent.ID, ev: timeline.Event): Promise<void> {
    this.delivered.push({ id, ev });
    if (this.err !== undefined) throw this.err;
  }
}

const now = new Date("2026-12-26T09:00:00Z");

type Env = {
  svc: Service;
  log: outcometest.Log;
  git: outcometest.Git;
  github: outcometest.GitHub;
  sessions: FakeSessions;
  lead: agent.Agent;
  agent: agent.Agent;
};

// newEnv はリード(nimbus にブランチを切っている)とエージェントが 1 体ずつのタスクで、PR がまだ無く、進んだコミットが 2 つある状態を作る。
function newEnv(): Env {
  return newEnvOn(branch.newName("fix-login"));
}

// newEnvOn は newEnv と同じ状態を、エージェントのブランチを b にして作る。
function newEnvOn(b: branch.Name): Env {
  const taskDir = fspathtest.abs("/ws/alpha/tasks/fix-login");
  const log = new outcometest.Log();
  const git = new outcometest.Git({ log, diff: new outcome.Changes({ commits: 2 }) });
  const github = new outcometest.GitHub({ log, origin: outcome.newRemote("github.com", "kukv", "aurora", true) });
  const lead = agent.newLead(agent.newID(), taskDir);
  const a = agent.newAgent(
    agent.newID(),
    agent.newName("aurora"),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/aurora")),
    fspathtest.abs("/ghq/github.com/kukv/aurora"),
    taskDir.join("aurora"),
    b,
    branch.newName("main"),
    agent.approvalApproved,
  );
  const tk = new task.Task({
    id: task.newID(),
    // workspace.Name には空の値が無いので、置き場所に合わせて埋める
    workspace: workspace.newName("alpha"),
    name: task.newName("fix-login"),
    dir: taskDir,
    mode: task.modeLead,
    lead: { ok: true, value: lead },
    agents: [a],
    checkouts: [
      {
        name: agent.newName("nimbus"),
        repo: repo.newPath(fspathtest.path("/ghq/github.com/kukv/nimbus")),
        repoDir: fspathtest.abs("/ghq/github.com/kukv/nimbus"),
        worktree: taskDir.join("nimbus"),
        base: branch.newName("develop"),
        branch: branch.newName("fix-login"),
      },
    ],
  });
  const sessions = new FakeSessions();
  const svc = new Service({ tasks: new FakeTasks([tk]), git, gitHub: github, sessions, now: () => now });
  return { svc, log, git, github, sessions, lead, agent: a };
}

function pullRequest(e: Env, number: number, state: outcome.State, sinceAgent: number): outcome.PullRequest {
  return {
    number,
    url: "",
    title: "",
    state,
    review: outcome.reviewNone,
    ci: outcome.ciNone,
    createdAt: new Date(e.agent.id.issuedAt().getTime() + sinceAgent),
  };
}

// 投げたものを返す。投げなければ落とす。
async function caught(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    if (e instanceof Error) return e;
    throw e;
  }
  throw new Error("投げなかった");
}

const noticeText = "PR を作ってください。本文は tsumugi:agent-rules スキルの「PR の本文」の決まりに従ってください。";

describe("TestRequestDeliversNotice", () => {
  test("RequestDeliversNotice", async () => {
    const e = newEnv();
    await e.svc.requestPullRequest(e.agent.id, e.agent.name);
    expect(e.sessions.delivered.length).toBe(1);
    const [d] = e.sessions.delivered;
    expect(d?.id).toBe(e.agent.id);
    expect(d?.ev.kind).toBe(timeline.kindMessage);
    expect(d?.ev.from).toBe(timeline.fromApp);
    expect(d?.ev.role).toBe(timeline.roleUser);
    expect(d?.ev.text).toBe(noticeText);
    expect(d?.ev.at).toEqual(now);
    // アプリは push も gh pr create もしない
    expect(e.log.calls).toEqual(["changes", "remote", "list"]);
  });
});

// 止まっていて起動に失敗し、溜めただけなら、次に起動したときに届くので成功にする。
describe("TestRequestTreatsQueuedAsSuccess", () => {
  test("RequestTreatsQueuedAsSuccess", async () => {
    const e = newEnv();
    e.sessions.err = new QueuedError({ cause: new Error("起動できません") });
    await e.svc.requestPullRequest(e.agent.id, e.agent.name);
    expect(e.sessions.delivered.length).toBe(1);
  });
});

describe("TestRequestPropagatesDeliverFailure", () => {
  test("RequestPropagatesDeliverFailure", async () => {
    const e = newEnv();
    e.sessions.err = new Error("記録できません");
    await expect(e.svc.requestPullRequest(e.agent.id, e.agent.name)).rejects.toBe(e.sessions.err);
  });
});

// PR があるか分からないまま頼まない。
describe("TestRequestStopsWhenLookupFails", () => {
  test("RequestStopsWhenLookupFails", async () => {
    const e = newEnv();
    e.github.listErr = new Error("offline");
    await expect(e.svc.requestPullRequest(e.agent.id, e.agent.name)).rejects.toBe(e.github.listErr);
    expect(e.sessions.delivered).toEqual([]);
  });
});

// GitHub のリポジトリか分からないまま頼まない。
describe("TestRequestStopsWhenRemoteFails", () => {
  test("RequestStopsWhenRemoteFails", async () => {
    const e = newEnv();
    e.github.remoteErr = new Error("gh がありません");
    await expect(e.svc.requestPullRequest(e.agent.id, e.agent.name)).rejects.toBe(e.github.remoteErr);
    expect(e.sessions.delivered).toEqual([]);
  });
});

describe("TestRequestRefusesNotHosted", () => {
  test("RequestRefusesNotHosted", async () => {
    const e = newEnv();
    e.github.origin = outcome.newRemote("gitlab.com", "kukv", "aurora", false);
    const err = await caught(e.svc.requestPullRequest(e.agent.id, e.agent.name));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toBe("いまの状態ではできません: GitHub のリポジトリではないため、PR を作れません");
    // GitHub ではないのに PR を調べず、頼みもしない
    expect(e.log.calls).not.toContain("list");
    expect(e.sessions.delivered).toEqual([]);
  });
});

describe("TestRequestRefusesExisting", () => {
  for (const state of [outcome.stateOpen, outcome.stateMerged, outcome.stateClosed]) {
    test(state, async () => {
      const e = newEnv();
      e.github.prs = [pullRequest(e, 7, state, hour)];
      const err = await caught(e.svc.requestPullRequest(e.agent.id, e.agent.name));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.message).toBe("いまの状態ではできません: PR #7 がもうあります");
      expect(e.sessions.delivered).toEqual([]);
    });
  }
});

describe("TestRequestRefusesNoCommits", () => {
  test("RequestRefusesNoCommits", async () => {
    const e = newEnv();
    e.git.diff = new outcome.Changes({ uncommitted: 3 });
    const err = await caught(e.svc.requestPullRequest(e.agent.id, e.agent.name));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toBe("いまの状態ではできません: PR にするコミットがありません");
    expect(e.sessions.delivered).toEqual([]);
  });
});

describe("TestPullRequestPresent", () => {
  test("PullRequestPresent", async () => {
    const e = newEnv();
    e.github.prs = [pullRequest(e, 5, outcome.stateOpen, hour)];
    const { pr, presence } = await e.svc.pullRequest(e.agent.id, e.agent.name);
    expect(outcome.isPresent(presence)).toBe(true);
    expect(pr.ok && pr.value.number).toBe(5);
  });
});

describe("TestPullRequestSkipsOlderThanAgent", () => {
  test("PullRequestSkipsOlderThanAgent", async () => {
    const e = newEnv();
    e.github.prs = [pullRequest(e, 3, outcome.stateMerged, -hour)];
    const { pr, presence } = await e.svc.pullRequest(e.agent.id, e.agent.name);
    expect(outcome.isAbsent(presence)).toBe(true);
    expect(pr.ok).toBe(false);
  });
});

// origin の形が分からないリポジトリ(infra は空の Remote を返す)も GitHub ではない。
describe("TestPullRequestUnknownOriginNotHosted", () => {
  test("PullRequestUnknownOriginNotHosted", async () => {
    const e = newEnv();
    // 空の Remote
    e.github.origin = outcome.newRemote("", "", "", false);
    const { presence } = await e.svc.pullRequest(e.agent.id, e.agent.name);
    expect(outcome.isNotHosted(presence)).toBe(true);
  });
});

describe("TestPullRequestNotHosted", () => {
  test("PullRequestNotHosted", async () => {
    const e = newEnv();
    e.github.origin = outcome.newRemote("gitlab.com", "kukv", "aurora", false);
    const { pr, presence } = await e.svc.pullRequest(e.agent.id, e.agent.name);
    expect(outcome.isNotHosted(presence)).toBe(true);
    expect(pr.ok).toBe(false);
    // GitHub ではないのに PR を調べない
    expect(e.log.calls).not.toContain("list");
  });
});

// リードの worktree は、チェックアウトの場所とブランチで調べ、どの PR かが分かる文でリードに頼む。
describe("TestLeadWorktree", () => {
  test("LeadWorktree", async () => {
    const e = newEnv();
    const name = agent.newName("nimbus");
    await e.svc.requestPullRequest(e.lead.id, name);
    const worktree = fspathtest.abs("/ws/alpha/tasks/fix-login/nimbus");
    expect(e.git.targets).toEqual([{ worktree, branch: branch.newName("fix-login"), base: branch.newName("develop") }]);
    expect(e.github.remoteDir).toEqual(fspathtest.abs("/ghq/github.com/kukv/nimbus"));
    expect(e.github.listedHead).toEqual(branch.newName("fix-login"));
    expect(e.sessions.delivered.map((d) => [d.id, d.ev.text])).toEqual([
      [e.lead.id, `worktree「nimbus」のブランチ fix-login の ${noticeText}`],
    ]);
  });
});

// リードの行の「作るより前」は、リードが付いた時刻で決める。
describe("TestLeadPullRequestSkipsOlderThanLead", () => {
  test("LeadPullRequestSkipsOlderThanLead", async () => {
    const e = newEnv();
    const since = (ms: number) => new Date(e.lead.id.issuedAt().getTime() + ms);
    const name = agent.newName("nimbus");
    e.github.prs = [{ ...pullRequest(e, 3, outcome.stateMerged, 0), createdAt: since(-1) }];
    expect(outcome.isAbsent((await e.svc.pullRequest(e.lead.id, name)).presence)).toBe(true);

    e.github.prs = [{ ...pullRequest(e, 4, outcome.stateMerged, 0), createdAt: since(0) }];
    const { pr } = await e.svc.pullRequest(e.lead.id, name);
    expect(pr.ok && pr.value.number).toBe(4);
  });
});

// ブランチを切る前は、空のブランチ名で git と gh を呼ばない。
describe("TestWithoutBranch", () => {
  test("WithoutBranch", async () => {
    const e = newEnvOn(branch.zeroName);
    const { id, name } = e.agent;
    const errs: Record<string, Error> = {
      changes: await caught(e.svc.changes(id, name)),
      pullRequest: await caught(e.svc.pullRequest(id, name)),
      requestPullRequest: await caught(e.svc.requestPullRequest(id, name)),
    };
    for (const err of Object.values(errs)) {
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.message).toBe("いまの状態ではできません: まだブランチがありません");
    }
    expect(e.log.calls).toEqual([]);
  });
});
