// エージェントのブランチの PR(Go の internal/domain/outcome/pullrequest.go に当たる)。
import type { Maybe } from "../maybe";
import type { CI } from "./checks";

// PR の状態。
export type State = "draft" | "open" | "merged" | "closed";

export const stateDraft: State = "draft";
export const stateOpen: State = "open";
export const stateMerged: State = "merged";
export const stateClosed: State = "closed";

export function isDraft(s: State): boolean {
  return s === stateDraft;
}
export function isMerged(s: State): boolean {
  return s === stateMerged;
}
export function isClosed(s: State): boolean {
  return s === stateClosed;
}
// まだ閉じていない状態(draft, open)かを返す。
export function isOpen(s: State): boolean {
  return s === stateOpen || isDraft(s);
}

// PR のレビューの状況。
export type Review = "none" | "required" | "approved" | "changes_requested";

export const reviewNone: Review = "none";
export const reviewRequired: Review = "required";
export const reviewApproved: Review = "approved";
export const reviewChangesRequested: Review = "changes_requested";

export function isNone(r: Review): boolean {
  return r === reviewNone;
}
export function isRequired(r: Review): boolean {
  return r === reviewRequired;
}
export function isApproved(r: Review): boolean {
  return r === reviewApproved;
}
export function isChangesRequested(r: Review): boolean {
  return r === reviewChangesRequested;
}

// エージェントのブランチの PR。
export type PullRequest = {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly state: State;
  readonly review: Review;
  readonly ci: CI;
  readonly createdAt: Date;
};

// a が b より選ばれるべきかを返す。開いているものが先で、同じなら番号の大きいもの。
function preferred(a: PullRequest, b: PullRequest): boolean {
  if (isOpen(a.state) !== isOpen(b.state)) return isOpen(a.state);
  return a.number > b.number;
}

// 画面に出す PR を選ぶ。since より前に作られたものは、昔の同名ブランチの PR なので除く。
// 残りは開いているものを優先し、同じなら番号の大きいものを選ぶ。
export function pick(prs: readonly PullRequest[], since: Date): Maybe<PullRequest> {
  let best: Maybe<PullRequest> = { ok: false };
  for (const p of prs) {
    if (p.createdAt.getTime() < since.getTime()) continue;
    if (!best.ok || preferred(p, best.value)) best = { ok: true, value: p };
  }
  return best;
}
