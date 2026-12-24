import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as outcome from "../../domain/outcome/outcome";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as outcometest from "./outcometest/fake";
import { Service, type Tasks } from "./service";

const hour = 60 * 60 * 1000;

// Tasks のフェイク(Go は tasktest.Repository を使う。ここで要るのは findByAgent だけ)。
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

type Env = {
  svc: Service;
  log: outcometest.Log;
  git: outcometest.Git;
  github: outcometest.GitHub;
  orchestrator: agent.Agent;
  agent: agent.Agent;
};

// newEnv はオーケストレーターとエージェントが 1 体ずつのタスクで、PR がまだ無く、進んだコミットが 2 つある状態を作る。
function newEnv(): Env {
  return newEnvOn(branch.newName("fix-login"));
}

// newEnvOn は newEnv と同じ状態を、エージェントのブランチを b にして作る。
function newEnvOn(b: branch.Name): Env {
  const taskDir = fspathtest.abs("/ws/alpha/tasks/fix-login");
  const log = new outcometest.Log();
  const git = new outcometest.Git({ log, diff: new outcome.Changes({ commits: 2 }), subjects: ["fix: a", "test: b"] });
  const github = new outcometest.GitHub({ log, origin: outcome.newRemote("github.com", "kukv", "br-cluster", true) });
  const orchestrator = agent.newOrchestrator(agent.newID(), taskDir);
  const a = agent.newAgent(
    agent.newID(),
    agent.newName("br-cluster"),
    repo.newPath(fspathtest.path("/ghq/github.com/kukv/br-cluster")),
    fspathtest.abs("/ghq/github.com/kukv/br-cluster"),
    taskDir.join("br-cluster"),
    b,
    branch.newName("main"),
  );
  const tk = new task.Task({
    id: task.newID(),
    // Go は Workspace を省く(ゼロ値)。TS の workspace.Name には空の値が無いので、置き場所に合わせて埋める
    workspace: workspace.newName("alpha"),
    name: task.newName("fix-login"),
    dir: taskDir,
    mode: task.modeOrchestrated,
    orchestrator: { ok: true, value: orchestrator },
    agents: [a],
  });
  const svc = new Service({ tasks: new FakeTasks([tk]), git, gitHub: github });
  return { svc, log, git, github, orchestrator, agent: a };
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

describe("TestCreatePushesThenCreates", () => {
  test("CreatePushesThenCreates", async () => {
    const e = newEnv();
    await e.svc.createPullRequest(e.agent.id);
    expect(e.log.calls).toEqual(["changes", "remote", "list", "push", "subjects", "create"]);
    const a = e.agent;
    const diff: outcometest.Target = { worktree: a.worktree, branch: a.branch, base: a.base };
    const push: outcometest.Target = { worktree: a.worktree, branch: a.branch, base: branch.zeroName };
    expect(e.git.targets).toEqual([diff, push, diff]);
    expect(e.github.remoteDir).toEqual(a.repoDir);
    expect(e.github.listedRemote).toBe(e.github.origin);
    expect(e.github.listedHead).toEqual(a.branch);
    expect(e.github.created).toEqual({ remote: e.github.origin, head: a.branch, base: a.base, title: "fix: a", body: "- fix: a\n- test: b" });
  });
});

describe("TestCreateStopsWhenPushFails", () => {
  test("CreateStopsWhenPushFails", async () => {
    const e = newEnv();
    e.git.pushErr = new Error("rejected");
    // pushErr をそのまま返す
    await expect(e.svc.createPullRequest(e.agent.id)).rejects.toBe(e.git.pushErr);
    // push に失敗したのに PR を作らない
    expect(e.log.calls).not.toContain("create");
  });
});

// PR があるか分からないまま push しない。
describe("TestCreateStopsWhenLookupFails", () => {
  test("CreateStopsWhenLookupFails", async () => {
    const e = newEnv();
    e.github.listErr = new Error("offline");
    await expect(e.svc.createPullRequest(e.agent.id)).rejects.toBe(e.github.listErr);
    expect(e.log.calls).not.toContain("push");
  });
});

// GitHub のリポジトリか分からないまま push しない。
describe("TestCreateStopsWhenRemoteFails", () => {
  test("CreateStopsWhenRemoteFails", async () => {
    const e = newEnv();
    e.github.remoteErr = new Error("gh がありません");
    await expect(e.svc.createPullRequest(e.agent.id)).rejects.toBe(e.github.remoteErr);
    expect(e.log.calls).not.toContain("push");
  });
});

describe("TestCreatePullRequestRefusesNotHosted", () => {
  test("CreatePullRequestRefusesNotHosted", async () => {
    const e = newEnv();
    e.github.origin = outcome.newRemote("gitlab.com", "kukv", "br-cluster", false);
    const err = await caught(e.svc.createPullRequest(e.agent.id));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toBe("いまの状態ではできません: GitHub のリポジトリではないため、PR を作れません");
    // GitHub ではないのに PR を調べず、push もしない
    expect(e.log.calls).not.toContain("push");
    expect(e.log.calls).not.toContain("list");
  });
});

describe("TestCreateRefusesExisting", () => {
  for (const state of [outcome.stateOpen, outcome.stateMerged, outcome.stateClosed]) {
    test(state, async () => {
      const e = newEnv();
      e.github.prs = [pullRequest(e, 7, state, hour)];
      const err = await caught(e.svc.createPullRequest(e.agent.id));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.message).toBe("いまの状態ではできません: PR #7 がもうあります");
      expect(e.log.calls).not.toContain("push");
    });
  }
});

describe("TestCreateRefusesWithoutCommits", () => {
  test("CreateRefusesWithoutCommits", async () => {
    const e = newEnv();
    e.git.diff = new outcome.Changes({ uncommitted: 3 });
    const err = await caught(e.svc.createPullRequest(e.agent.id));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toBe("いまの状態ではできません: PR にするコミットがありません");
    expect(e.log.calls).not.toContain("push");
  });
});

// 確かめたあとに、動いているエージェントがコミットを取り消すことがある。
describe("TestCreateRefusesWhenCommitsDisappear", () => {
  test("CreateRefusesWhenCommitsDisappear", async () => {
    const e = newEnv();
    e.git.subjects = [];
    await expect(e.svc.createPullRequest(e.agent.id)).rejects.toBeInstanceOf(ConflictError);
    expect(e.log.calls).not.toContain("create");
  });
});

describe("TestPullRequestPresent", () => {
  test("PullRequestPresent", async () => {
    const e = newEnv();
    e.github.prs = [pullRequest(e, 5, outcome.stateOpen, hour)];
    const { pr, presence } = await e.svc.pullRequest(e.agent.id);
    expect(outcome.isPresent(presence)).toBe(true);
    expect(pr.ok && pr.value.number).toBe(5);
  });
});

describe("TestPullRequestSkipsOlderThanAgent", () => {
  test("PullRequestSkipsOlderThanAgent", async () => {
    const e = newEnv();
    e.github.prs = [pullRequest(e, 3, outcome.stateMerged, -hour)];
    const { pr, presence } = await e.svc.pullRequest(e.agent.id);
    expect(outcome.isAbsent(presence)).toBe(true);
    expect(pr.ok).toBe(false);
  });
});

// origin の形が分からないリポジトリ(infra は空の Remote を返す)も GitHub ではない。
describe("TestPullRequestUnknownOriginNotHosted", () => {
  test("PullRequestUnknownOriginNotHosted", async () => {
    const e = newEnv();
    // Go の outcome.Remote{}
    e.github.origin = outcome.newRemote("", "", "", false);
    const { presence } = await e.svc.pullRequest(e.agent.id);
    expect(outcome.isNotHosted(presence)).toBe(true);
  });
});

describe("TestPullRequestNotHosted", () => {
  test("PullRequestNotHosted", async () => {
    const e = newEnv();
    e.github.origin = outcome.newRemote("gitlab.com", "kukv", "br-cluster", false);
    const { pr, presence } = await e.svc.pullRequest(e.agent.id);
    expect(outcome.isNotHosted(presence)).toBe(true);
    expect(pr.ok).toBe(false);
    // GitHub ではないのに PR を調べない
    expect(e.log.calls).not.toContain("list");
  });
});

describe("TestOrchestratorHasNoOutcome", () => {
  test("OrchestratorHasNoOutcome", async () => {
    const e = newEnv();
    const id = e.orchestrator.id;
    const errs: Record<string, Error> = {
      changes: await caught(e.svc.changes(id)),
      pullRequest: await caught(e.svc.pullRequest(id)),
      createPullRequest: await caught(e.svc.createPullRequest(id)),
    };
    for (const err of Object.values(errs)) {
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.message).toBe("いまの状態ではできません: オーケストレーターには成果がありません");
    }
    expect(e.log.calls).toEqual([]);
  });
});

// ブランチを切る前は、空のブランチ名で git と gh を呼ばない。
describe("TestWithoutBranch", () => {
  test("WithoutBranch", async () => {
    const e = newEnvOn(branch.zeroName);
    const id = e.agent.id;
    const errs: Record<string, Error> = {
      changes: await caught(e.svc.changes(id)),
      pullRequest: await caught(e.svc.pullRequest(id)),
      createPullRequest: await caught(e.svc.createPullRequest(id)),
    };
    for (const err of Object.values(errs)) {
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.message).toBe("いまの状態ではできません: まだブランチがありません");
    }
    expect(e.log.calls).toEqual([]);
  });
});
