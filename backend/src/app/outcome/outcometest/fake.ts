// app/outcome のテスト用のフェイク。
// テストを持たない補助。テストのファイルからだけ import する。
import * as branch from "../../../domain/branch/branch";
import * as fspath from "../../../domain/fspath/fspath";
import * as outcome from "../../../domain/outcome/outcome";
import type { Git as OutcomeGit, GitHub as OutcomeGitHub } from "../service";

// Log は Git と GitHub が共有する呼び出しの記録。呼ばれた順に "changes" / "remote" / "list" を積む。
export class Log {
  readonly calls: string[] = [];
}

// Target は Git に渡された引数。
export type Target = {
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name;
  readonly base: branch.Name;
};

// Git は outcome の Git のフェイク。diff を返す。
export class Git implements OutcomeGit {
  readonly log: Log;
  diff: outcome.Changes;

  readonly targets: Target[] = []; // 呼ばれた順の引数

  constructor(init: { log: Log; diff?: outcome.Changes }) {
    this.log = init.log;
    this.diff = init.diff ?? new outcome.Changes({});
  }

  async changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name): Promise<outcome.Changes> {
    this.log.calls.push("changes");
    this.targets.push({ worktree, branch: b, base });
    return this.diff;
  }
}

// GitHub は outcome の GitHub のフェイク。origin か remoteErr、prs か listErr を返す。
export class GitHub implements OutcomeGitHub {
  readonly log: Log;
  origin: outcome.Remote;
  remoteErr: unknown;
  prs: outcome.PullRequest[] = [];
  listErr: unknown;

  remoteDir: fspath.Abs = fspath.zeroAbs;
  listedRemote: outcome.Remote | undefined;
  listedHead: branch.Name = branch.zeroName;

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

}
