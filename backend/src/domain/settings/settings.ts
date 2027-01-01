// 利用者が変えられる設定の値。
import { ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { equalFold } from "../strings";
import { type AISettings, defaultAISettings } from "./ai";

export * from "./ai";

// リポジトリとワークスペースの置き場所。
export type Locations = {
  readonly repoRoots: readonly fspath.Abs[];
  readonly workspaceRoot: fspath.Abs;
};

// リポジトリの置き場所が 0 個か、ワークスペースの置き場所が無ければ ValidationError を投げる。
// 同じリポジトリの置き場所は、大文字と小文字を区別せずに 1 つにまとめる。
export function newLocations(repoRoots: readonly fspath.Abs[], workspaceRoot: fspath.Abs | undefined): Locations {
  if (repoRoots.length === 0) {
    throw new ValidationError("リポジトリの置き場所を 1 つ以上指定してください");
  }
  if (workspaceRoot === undefined) {
    throw new ValidationError("ワークスペースの置き場所を指定してください");
  }
  const roots: fspath.Abs[] = [];
  for (const r of repoRoots) {
    if (!roots.some((o) => equalFold(o.toString(), r.toString()))) {
      roots.push(r);
    }
  }
  return { repoRoots: roots, workspaceRoot };
}

// 閉じたエージェントを、タスクごとに残す数の初期値。
export const defaultKeepClosed = 5;
const maxKeepClosed = 100;

// 閉じたエージェントをタスクごとに残す数を確かめて返す。0〜100 の整数でなければ ValidationError を投げる。
export function newKeepClosed(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > maxKeepClosed) {
    throw new ValidationError(`クローズ済みのエージェントを残す数は 0〜${maxKeepClosed} の整数で指定してください`);
  }
  return n;
}

// 利用者の設定。locations のほかを省けば、何も変えていない設定。
export class Settings {
  // undefined は「未設定」。
  readonly locations: Locations | undefined;
  readonly ai: AISettings;
  // 閉じたエージェントを、タスクごとに新しい順に残す数。はみ出したものは自動で消す。
  readonly keepClosed: number;

  constructor(init: {
    readonly locations: Locations | undefined;
    readonly ai?: AISettings;
    readonly keepClosed?: number;
  }) {
    this.locations = init.locations;
    this.ai = init.ai ?? defaultAISettings;
    this.keepClosed = init.keepClosed ?? defaultKeepClosed;
  }

  // 置き場所が決まっていて、ワークスペースとタスクを作れるかを返す。
  ready(): boolean {
    return this.locations !== undefined;
  }
}
