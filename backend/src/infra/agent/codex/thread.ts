// 会話(thread)を開くまでの問い合わせ。
import type { StartOptions } from "../../../app/session/cli";
import { ConflictError } from "../../../domain/errors";
import type * as model from "../../../domain/model/model";
import type * as usage from "../../../domain/usage/usage";
import { arr, type Obj, obj, str } from "./json";
import { type CatalogModel, isRecorded, modelsOf } from "./protocol";
import { type AppServer, RpcError } from "./server";
import { dynamicTools } from "./tools";
import { planOf } from "./usage";

const errSteered = "この発言は、作業の途中で送ったので編集できません";

// 使えるスキル。
export type Skill = { readonly name: string; readonly description: string; readonly path: string };

// listAll は一覧を、続きが無くなるまで読む。
async function listAll(server: AppServer, method: string, params: Obj): Promise<unknown[]> {
  const out: unknown[] = [];
  let cursor = "";
  do {
    const res = await server.request(method, { ...params, ...(cursor === "" ? {} : { cursor }) });
    out.push(...arr(res["data"]));
    cursor = str(res["nextCursor"]);
  } while (cursor !== "");
  return out;
}

export async function listModels(server: AppServer): Promise<CatalogModel[]> {
  return modelsOf(await listAll(server, "model/list", {}));
}

// listSkills は cwd で使えるスキル。切ってあるものは除く。
export async function listSkills(server: AppServer, cwd: string): Promise<Skill[]> {
  const res = await server.request("skills/list", { cwds: [cwd] });
  return arr(res["data"])
    .flatMap((d) => arr(obj(d)["skills"]))
    .map(obj)
    .filter((s) => s["enabled"] !== false && str(s["name"]) !== "")
    .map((s) => ({ name: str(s["name"]), description: str(s["description"]), path: str(s["path"]) }));
}

// requireLogin は Codex にログインしていなければ ConflictError を投げる。
// ログインの要らない接続先を自分で設定した人は断らない。
export async function requireLogin(server: AppServer): Promise<void> {
  const res = await server.request("account/read", {});
  if (res["requiresOpenaiAuth"] !== true || (res["account"] ?? undefined) !== undefined) return;
  throw new ConflictError("Codex にログインしていません。ターミナルで codex login を実行してください");
}

// 使用率の返事を待つ上限(ミリ秒)。動いているプロセスに順に問い合わせるので、短くする。
const planTimeoutMs = 5000;

// readPlan はプランの使用率を問い合わせる。ChatGPT のプランでログインしていなければ(API キーなど)undefined。
export async function readPlan(server: AppServer): Promise<usage.Plan | undefined> {
  const takenAt = new Date();
  try {
    return planOf(await server.request("account/rateLimits/read", {}, planTimeoutMs), takenAt);
  } catch (e) {
    if (e instanceof RpcError && e.message.includes("authentication required")) return undefined;
    throw e;
  }
}

// startThread は新しい会話を始める。最初の発言までは保存されない。
export function startThread(
  server: AppServer,
  opts: StartOptions,
  choice: model.Choice,
  profile: string | undefined,
): Promise<Obj> {
  return server.request("thread/start", {
    ...common(opts, choice, profile),
    ...(choice.model === undefined ? {} : { model: choice.model.toString() }),
    dynamicTools: dynamicTools(opts.tools),
  });
}

// resumeThread は会話 id を続きから開く。記録が残っていなければ undefined。
// モデルを渡さないと会話に残ったモデルのままになるので、「既定」なら利用者の今の設定のモデルを調べて渡す。
export async function resumeThread(
  server: AppServer,
  id: string,
  opts: StartOptions,
  choice: model.Choice,
  profile: string | undefined,
): Promise<Obj | undefined> {
  const chosen =
    choice.model === undefined ? await userModel(server, opts.cwd.toString()) : { model: choice.model.toString() };
  try {
    return await server.request("thread/resume", {
      threadId: id,
      excludeTurns: true,
      ...common(opts, choice, profile),
      ...chosen,
    });
  } catch (e) {
    if (e instanceof RpcError && e.message.includes("no rollout found")) return undefined;
    throw e;
  }
}

function common(opts: StartOptions, choice: model.Choice, profile: string | undefined): Obj {
  return {
    cwd: opts.cwd.toString(),
    developerInstructions: opts.systemPrompt,
    ...(profile === undefined ? {} : { permissions: profile }),
    ...(choice.effort === "" ? {} : { config: { model_reasoning_effort: choice.effort } }),
  };
}

// userModel は利用者の設定のモデル。設定に無ければ、Codex の初期のモデル。
async function userModel(server: AppServer, cwd: string): Promise<Obj> {
  const config = obj((await server.request("config/read", { cwd }))["config"]);
  const provider = str(config["model_provider"]);
  const name = str(config["model"]) || (await listModels(server)).find((m) => m.isDefault)?.model.id.toString();
  if (name === undefined) throw new ConflictError("Codex の既定のモデルが分かりません。モデルを選んでください");
  return { model: name, ...(provider === "" ? {} : { modelProvider: provider }) };
}

// 書き直しの戻り先。before は、このターンから後を消す(無ければ消すものは無い)。
export type Rewind = { readonly before: string | undefined };

// rewindTo は、記録 resumeAt(protocol.ts の pointID)までの会話に戻すときに、どこから消すかを調べる。
// 戻り先のターンが会話に無ければ undefined。
// codex はターンの途中には戻れない。戻り先のあとに同じターンのやり取りがあれば(作業の途中で送った発言の書き直し)、ConflictError。
export async function rewindTo(server: AppServer, id: string, resumeAt: string): Promise<Rewind | undefined> {
  const [turnID = "", itemID = ""] = resumeAt.split(":");
  const turns = await listAll(server, "thread/turns/list", {
    threadId: id,
    sortDirection: "asc",
    itemsView: "notLoaded",
  });
  const ids = turns.map((t) => str(obj(t)["id"]));
  const at = ids.indexOf(turnID);
  if (at < 0) return undefined;
  const rows = await listAll(server, "thread/items/list", { threadId: id, turnId: turnID, sortDirection: "asc" });
  const items = rows.map((r) => obj(obj(r)["item"])).filter(isRecorded);
  const point = items.findIndex((i) => i["id"] === itemID);
  // 戻り先の作業が残っていない(中断されたなど)なら、途中で送った発言があるかだけを見る
  const isMiddle = point < 0 ? items.filter((i) => i["type"] === "userMessage").length > 1 : point < items.length - 1;
  if (isMiddle) throw new ConflictError(errSteered);
  return { before: ids[at + 1] };
}
