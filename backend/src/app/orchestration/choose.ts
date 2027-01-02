// ws_spawn で作るエージェントの AI、モデル、エフォートを決める。
import { ConflictError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as usage from "../../domain/usage/usage";
import type { Ask } from "../session/cli";
import type { Deps } from "./service";
import type { SpawnInput } from "./tools";

const denied =
  "利用者の許可が得られなかったので、エージェントを作っていません。ws_spawn をやり直さず、どうするかを利用者に聞いてください";

// Chosen は決めた選択と、それについて伝える文。
type Chosen = {
  readonly choice: model.Choice;
  readonly note: usage.SpawnNote;
};

// chooseAI は、利用者の指定(input)、画面の選択 chosen、自動の順で AI を決め、その AI のモデルとエフォートを決める。
// 自動で、どの AI も使用率が高ければ、ask で利用者に確かめる。使えない指定は、確かめる前に断る。
// 待つ間に取り消されていたら signal.reason を投げる(使用率の問い合わせは共有なので止められず、答えのあとで見る)。
export async function chooseAI(
  d: Deps,
  chosen: model.SpawnChoice,
  input: SpawnInput,
  ask: Ask,
  signal?: AbortSignal,
): Promise<Chosen> {
  const { ai: setting } = await d.settings.load(signal);
  const spawnOf = async (ai: model.AI) => setting.spawn(ai, chosen, input, await d.models.last(ai, signal));
  const by = setting.spawnAI(input.ai, chosen);
  if (by.kind !== "usage") {
    const { choice, lost } = await spawnOf(by.ai);
    return { choice, note: usage.spawnNote(by, input.kind, lost) };
  }

  const plans = await d.sessions.planUsage(signal);
  signal?.throwIfAborted();
  const { preferred, threshold } = setting;
  const pick = usage.pickAuto({ enabled: new Set(setting.enabled()), preferred, threshold, plans, now: d.now() });
  const { choice, lost } = await spawnOf(pick.kind === "confirm" ? pick.preferred : pick.ai);
  const note = usage.spawnNote({ kind: "usage", reason: usage.autoReason(pick, threshold) }, input.kind, lost);
  if (pick.kind !== "confirm") return { choice, note };

  // 別の PC には最初の項目だけが渡るので、使用率は後に置く
  const asked = {
    title: input.title.toString(),
    reason: usage.excessText(pick.excesses),
    ai: model.label(pick.preferred),
  };
  const allowed = await ask(asked, signal);
  signal?.throwIfAborted();
  if (!allowed) throw new ConflictError(denied);
  // 答えを待つ間に、オフにされたかもしれない
  (await d.settings.load(signal)).ai.requireEnabled(pick.preferred);
  return { choice, note };
}
