// ガードの範囲の型。CLI を起動するときの指定(app/session/cli の StartOptions.guard)に入れ、
// infra のガードが判定(decide と decideLead)に渡す文字列の範囲に直す。
import type * as fspath from "../fspath/fspath";

// 道具に触らせないフォルダ(別の PC とつなぐ鍵の置き場所)。渡し忘れで守りが消えないように、空を型で禁じる。
export type Secrets = readonly [fspath.Abs, ...fspath.Abs[]];

// ガードの範囲。エージェントとリードで分ける。区分は kind で見分ける。
export type GuardScope = AgentGuard | LeadGuard;

// エージェントが触れてよい範囲。guard.decide の Scope に、文字列にして渡す。
export type AgentGuard = {
  readonly kind: "agent";
  // 担当の worktree。
  readonly worktree: fspath.Abs;
  // タスクのディレクトリ。ゼロ値なら、ほかの worktree を指すかは見ない。
  readonly taskDir: fspath.Abs;
  // 今、エージェントの spec が承認済みかを返す。道具が呼ばれるたびに引く。投げたらガードは拒否する。
  readonly approved: (signal?: AbortSignal) => Promise<boolean>;
  // 道具に触らせないフォルダ。
  readonly secrets: Secrets;
};

// リードが触れてよい範囲。リードの worktree とエージェントの worktree はエージェントを作るたびに変わるので、
// 道具が呼ばれるたびに current で今のタスクから引く(覚えておかない)。
export type LeadGuard = {
  readonly kind: "lead";
  // タスクのディレクトリ。
  readonly taskDir: fspath.Abs;
  // 今のリードの worktree とエージェントの worktree を返す。投げたらガードは拒否する。
  readonly current: (signal?: AbortSignal) => Promise<LeadWorktrees>;
  // 道具に触らせないフォルダ(AgentGuard の secrets と同じ)。
  readonly secrets: Secrets;
};

// リードから見た今の worktree。own はリードの worktree(どのエージェントにも渡していないチェックアウト)、agents はエージェントの worktree。
export type LeadWorktrees = {
  readonly own: readonly fspath.Abs[];
  readonly agents: readonly fspath.Abs[];
};
