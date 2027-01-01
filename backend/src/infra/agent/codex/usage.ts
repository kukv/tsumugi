// codex app-server の account/rateLimits/read の返事を読む。
import * as usage from "../../../domain/usage/usage";

type Obj = Record<string, unknown>;

function asObject(v: unknown): Obj | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

// windowOf は枠 1 つを読む。割合が無ければ undefined。長さと戻る時刻(Unix 時刻の秒)は、読めなければそれだけを無しにする。
function windowOf(v: unknown): usage.Window | undefined {
  const o = asObject(v);
  const percent = num(o?.["usedPercent"]);
  if (o === undefined || percent === undefined) return undefined;
  const at = num(o["resetsAt"]);
  return new usage.Window({
    minutes: num(o["windowDurationMins"]),
    percent,
    resetsAt: at === undefined ? undefined : new Date(at * 1000),
  });
}

// planOf は返事からプランの使用率を読む。rateLimits が無ければ undefined。takenAt は問い合わせた時刻。
// 枠が 1 つも無くても、上限に達したかは分かるので返す。モデルごとなどの枠(rateLimitsByLimitId)は読まない。
// プランの枠を使い切れば、追加のクレジットで動けても上限に達したとみなす。
export function planOf(res: unknown, takenAt: Date): usage.Plan | undefined {
  const r = asObject(res);
  const limits = asObject(r?.["rateLimits"]);
  if (r === undefined || limits === undefined) return undefined;
  const windows = [windowOf(limits["primary"]), windowOf(limits["secondary"])].filter((w) => w !== undefined);
  const limitReached =
    typeof limits["rateLimitReachedType"] === "string" ||
    limits["spendControlReached"] === true ||
    r["ordinaryUsageAllowed"] === false;
  return new usage.Plan({ windows, limitReached, takenAt });
}
