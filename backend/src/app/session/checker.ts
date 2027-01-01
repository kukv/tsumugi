// AI を使い始める前の確かめ。起動のときと、設定で AI をオンにしたときに使う。
import { ConflictError, errorText } from "../../domain/errors";
import * as model from "../../domain/model/model";
import type { Adapter, StartOptions } from "./cli";
import type { CommandStore, ModelStore } from "./repository";

export type CheckerDeps = {
  readonly clis: Readonly<Record<model.AI, Adapter>>;
  // AI ごとの、会話を始めずに CLI を起動する指定。
  readonly probes: Readonly<Record<model.AI, StartOptions>>;
  // ai の CLI に渡す同梱のスキルを置く。もう置いてあれば何もしない。
  readonly place: (ai: model.AI) => void;
  readonly commands: CommandStore;
  readonly models: ModelStore;
  // 1 回の確かめにかけてよい時間の上限。
  readonly timeoutMs: number;
};

export class Checker {
  private readonly deps: CheckerDeps;

  constructor(deps: CheckerDeps) {
    this.deps = deps;
  }

  // check は ai の CLI が使えるかを確かめ、使えるコマンドとモデルの一覧を取って、最後の一覧として残す。会話は始めない。
  // 使えなければ、利用者が直せる理由の ConflictError を投げる。上限の時間が過ぎたときも ConflictError にする
  // (素通しすると、画面に決まった文しか出ず、答えが無かったことが分からないため)。
  // 一覧だけが取れないか、残せないときは、ログに残して投げない(会話を始めれば、一覧が届く)。
  async check(ai: model.AI, signal?: AbortSignal): Promise<void> {
    const { clis, probes, place, commands, models, timeoutMs } = this.deps;
    const limit = AbortSignal.timeout(timeoutMs);
    const until = signal === undefined ? limit : AbortSignal.any([signal, limit]);
    let got;
    try {
      await clis[ai].prepare(probes[ai], until);
      place(ai);
      got = await clis[ai].catalog(probes[ai], until);
    } catch (cause) {
      if (!limit.aborted || signal?.aborted) throw cause;
      throw new ConflictError(
        `${model.cliName(ai)} が ${timeoutMs / 1000} 秒以内に応答しませんでした。もう一度試してください`,
        { cause },
      );
    }
    // 取れなかった理由はアダプターがログに残す
    if (got === undefined) return;
    try {
      await commands.saveLast(ai, got.commands);
      await models.saveLast(ai, got.models);
    } catch (err) {
      console.error("コマンドとモデルの一覧を保存できません", { ai, err: errorText(err) });
    }
  }
}
