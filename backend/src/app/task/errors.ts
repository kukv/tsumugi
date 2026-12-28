// タスクのユースケースが投げる、画面に理由のほかの情報も渡すエラー。
import type * as branch from "../../domain/branch/branch";
import { ConflictError, errorText } from "../../domain/errors";
import type * as repo from "../../domain/repo/repo";

// NeedBaseError は repo のデフォルトブランチが分からず、利用者に選んでもらう必要があることを表す。
// ConflictError の子にする(instanceof ConflictError で一致する)。
// message には ConflictError の前置きを付けない。
export class NeedBaseError extends ConflictError {
  readonly repo: repo.Path;
  readonly candidates: readonly branch.Name[];

  constructor(r: repo.Path, candidates: readonly branch.Name[]) {
    super();
    this.message = `${r.toString()} のデフォルトブランチを選んでください`;
    this.repo = r;
    this.candidates = candidates;
  }
}

// FetchFailedError は選んだリポのうち、git fetch に失敗したリポと、その理由を表す。
// NeedBaseError と同じく ConflictError の子で、message には前置きを付けない。
export class FetchFailedError extends ConflictError {
  readonly repos: readonly repo.Path[];
  readonly causes: readonly unknown[]; // repos と同じ順の、git fetch の失敗

  constructor(repos: readonly repo.Path[], causes: readonly unknown[]) {
    super();
    const parts = repos.map((r, i) => {
      const c = causes[i];
      return `${r.toString()}（${errorText(c)}）`;
    });
    this.message = "次のリポジトリを取得できませんでした: " + parts.join(", ");
    this.repos = repos;
    this.causes = causes;
  }
}
