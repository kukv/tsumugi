// app/outcome のテスト用のフェイク(Go の internal/app/outcome/outcometest に当たる)。
// テストを持たない補助。テストのファイルからだけ import する。
import * as branch from "../../../domain/branch/branch";
import * as fspath from "../../../domain/fspath/fspath";
import * as outcome from "../../../domain/outcome/outcome";
import type { Git as OutcomeGit, GitHub as OutcomeGitHub } from "../service";

// Log は Git と GitHub が共有する呼び出しの記録。呼ばれた順に "changes" / "push" / "subjects" / "remote" / "list" / "create" を積む。
export class Log {
  readonly calls: string[] = [];
}

// Target は Git に渡された引数。push では base が空の値。
export type Target = {
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name;
  readonly base: branch.Name;
};

// Git は outcome の Git のフェイク。diff と subjects を返し、pushErr があれば push で投げる。
export class Git implements OutcomeGit {
  readonly log: Log;
  diff: outcome.Changes;
  subjects: string[];
  pushErr: unknown;

  readonly targets: Target[] = []; // 呼ばれた順の引数

  constructor(init: { log: Log; diff?: outcome.Changes; subjects?: string[] }) {
    this.log = init.log;
    this.diff = init.diff ?? new outcome.Changes({});
    this.subjects = init.subjects ?? [];
  }

  private record(call: string, t: Target): void {
    this.log.calls.push(call);
    this.targets.push(t);
  }

  async changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name): Promise<outcome.Changes> {
    this.record("changes", { worktree, branch: b, base });
    return this.diff;
  }

  async commitSubjects(worktree: fspath.Abs, b: branch.Name, base: branch.Name): Promise<string[]> {
    this.record("subjects", { worktree, branch: b, base });
    return this.subjects;
  }

  async push(worktree: fspath.Abs, b: branch.Name): Promise<void> {
    this.record("push", { worktree, branch: b, base: branch.zeroName });
    if (this.pushErr !== undefined) throw this.pushErr;
  }
}

// Created は createPullRequest に渡された引数。
export type Created = {
  readonly remote: outcome.Remote;
  readonly head: branch.Name;
  readonly base: branch.Name;
  readonly title: string;
  readonly body: string;
};

// GitHub は outcome の GitHub のフェイク。origin か remoteErr、prs か listErr を返し、作った PR の引数を created に残す。
export class GitHub implements OutcomeGitHub {
  readonly log: Log;
  origin: outcome.Remote;
  remoteErr: unknown;
  prs: outcome.PullRequest[] = [];
  listErr: unknown;

  remoteDir: fspath.Abs = fspath.zeroAbs;
  listedRemote: outcome.Remote | undefined;
  listedHead: branch.Name = branch.zeroName;
  created: Created | undefined;

  constructor(init: { log: Log; origin: outcome.Remote }) {
    this.log = init.log;
    this.origin = init.origin;
  }

  async remote(repoDir: fspath.Abs): Promise<outcome.Remote> {
    this.log.calls.push("remote");
    this.remoteDir = repoDir;
    if (this.remoteErr !== undefined) throw this.remoteErr;
    return this.origin;
  }

  async pullRequests(r: outcome.Remote, head: branch.Name): Promise<outcome.PullRequest[]> {
    this.log.calls.push("list");
    this.listedRemote = r;
    this.listedHead = head;
    if (this.listErr !== undefined) throw this.listErr;
    return this.prs;
  }

  async createPullRequest(r: outcome.Remote, head: branch.Name, base: branch.Name, title: string, body: string): Promise<void> {
    this.log.calls.push("create");
    this.created = { remote: r, head, base, title, body };
  }
}
