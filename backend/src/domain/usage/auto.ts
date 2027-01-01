// エージェントを作る時の、使用率による AI の自動の選び方。
import * as model from "../model/model";
import type { Plan, Plans, Window } from "./usage";

// 使用率が超えているとみなした理由。limit は上限に達した、threshold は window の使用率が閾値を超えた。
export type Excess = { readonly kind: "limit" } | { readonly kind: "threshold"; readonly window: Window };

// 自動で選んだ結果。
export type AutoPick =
  // オンの AI が 1 つなので、それを使う(使用率は見ない)
  | { readonly kind: "only"; readonly ai: model.AI }
  // 優先する AI を使う
  | { readonly kind: "preferred"; readonly ai: model.AI }
  // 優先する AI(preferred)が excess で超えているので、もう一方(ai)を使う
  | { readonly kind: "fallback"; readonly ai: model.AI; readonly preferred: model.AI; readonly excess: Excess }
  // 全部超えているので、利用者に確かめる。許可されたら preferred を使う
  | { readonly kind: "confirm"; readonly preferred: model.AI; readonly excesses: ReadonlyMap<model.AI, Excess> };

// pickAuto は使う AI を選ぶ。enabled はオンの AI(1 つ以上)、threshold は閾値(%)。
// AI どうしの使用率は比べない(枠の大きさが違い、同じ % でも残りの量が違うため)。使用率が取れない AI は超えていないとみなす。
export function pickAuto(init: {
  readonly enabled: ReadonlySet<model.AI>;
  readonly preferred: model.AI;
  readonly threshold: number;
  readonly plans: Plans;
  readonly now: Date;
}): AutoPick {
  const { enabled, preferred, threshold, plans, now } = init;
  const [first, ...rest] = enabled;
  if (first !== undefined && rest.length === 0) return { kind: "only", ai: first };
  const excess = excessOf(plans.get(preferred), threshold, now);
  if (excess === undefined) return { kind: "preferred", ai: preferred };
  const excesses = new Map<model.AI, Excess>([[preferred, excess]]);
  for (const ai of enabled) {
    if (ai === preferred) continue;
    const other = excessOf(plans.get(ai), threshold, now);
    if (other === undefined) return { kind: "fallback", ai, preferred, excess };
    excesses.set(ai, other);
  }
  return { kind: "confirm", preferred, excesses };
}

// autoReason は、自動で選んだ AI とその理由の文。会話の知らせと ws_spawn の結果に出す。
// 知らせは別の PC にも見えるので、今の使用率は書かない(閾値だけ)。
export function autoReason(pick: AutoPick, threshold: number): string {
  const text = (ai: model.AI, why: string) => `自動で ${model.label(ai)} を選びました（${why}）`;
  switch (pick.kind) {
    case "only":
      return text(pick.ai, "オンの AI が 1 つのため");
    case "preferred":
      return text(pick.ai, "優先する AI");
    case "fallback": {
      const name = model.label(pick.preferred);
      const limit = pick.excess.kind === "limit";
      return text(pick.ai, limit ? `${name} が上限に達したため` : `${name} の使用率が ${threshold}% を超えたため`);
    }
    case "confirm":
      return text(pick.preferred, "どの AI も使用率が高いため、確認のうえで作成");
    default:
      return pick satisfies never;
  }
}

// excessText は、どの AI も超えていることを利用者に確かめるときに見せる、AI ごとの今の使用率の文。
export function excessText(excesses: ReadonlyMap<model.AI, Excess>): string {
  return [...excesses]
    .map(([ai, e], i) => {
      const last = i === excesses.size - 1;
      if (e.kind === "limit") return `${model.label(ai)} は上限に達して${last ? "います" : "いて"}`;
      const percent = Math.round(e.window.percent);
      return `${model.label(ai)} の${e.window.name()}の使用率が ${percent}%${last ? " です" : ""}`;
    })
    .join("、");
}

// excessOf は超えている理由を返す。超えていなければ undefined。閾値ちょうどは超えていない。
// 取り直せずに残った古い値で選ばないよう、now までに戻った枠は除き、そのときは上限に達した印も見ない。
function excessOf(plan: Plan | undefined, threshold: number, now: Date): Excess | undefined {
  if (plan === undefined) return undefined;
  const current = plan.windows.filter((w) => !w.hasReset(now));
  const stale = current.length < plan.windows.length;
  if ((plan.limitReached && !stale) || current.some((w) => w.percent >= 100)) return { kind: "limit" };
  const over = current.filter((w) => w.percent > threshold);
  if (over.length === 0) return undefined;
  return { kind: "threshold", window: over.reduce((a, b) => (b.percent > a.percent ? b : a)) };
}
