// AI の設定。使う AI、新しいタスクの初期値、AI を自動で選ぶときの値。
import { ConflictError, ValidationError } from "../errors";
import * as model from "../model/model";

// 1 つの AI の設定。model と effort は、この AI で作るエージェント用(AI だけが決まっているときに使う)。
export type AIUse = {
  readonly enabled: boolean;
  readonly model: model.ID | undefined;
  readonly effort: model.Effort;
};

// AISettings の組み立てに使う値。
export type AIInit = {
  readonly claude: AIUse;
  readonly openai: AIUse;
  readonly lead: model.Choice;
  readonly agent: model.Choice;
  readonly preferred: model.AI;
  readonly threshold: number;
};

let create: (init: AIInit) => AISettings;

export class AISettings {
  readonly claude: AIUse;
  readonly openai: AIUse;
  // 新しいタスクの、リードと、これから作るエージェントの初期値。どちらも、オンの AI を指す。
  readonly lead: model.Choice;
  readonly agent: model.Choice;
  // 自動で選ぶときに優先する AI と、もう一方に切り替える使用率(%)。
  readonly preferred: model.AI;
  readonly threshold: number;

  private constructor(init: AIInit) {
    this.claude = init.claude;
    this.openai = init.openai;
    this.lead = init.lead;
    this.agent = init.agent;
    this.preferred = init.preferred;
    this.threshold = init.threshold;
  }

  static {
    create = (init) => new AISettings(init);
  }

  // オンの AI を返す。
  enabled(): readonly model.AI[] {
    return model.ais.filter((ai) => this[ai].enabled);
  }

  // オフの AI なら ConflictError を投げる。会話を送るか、選ぶ前に呼ぶ。
  requireEnabled(ai: model.AI): void {
    if (!this[ai].enabled) throw new ConflictError(`${model.label(ai)} はオフです。設定でオンにすると使えます`);
  }

  // エージェント用に選んだ AI がオフなら、選び直し方を添えた ConflictError を投げる。エージェントを作る前に呼ぶ。
  requireSpawnable(choice: model.Choice): void {
    if (this[choice.ai].enabled) return;
    throw new ConflictError(
      `これから作るエージェントの AI(${model.label(choice.ai)})がオフです。利用者がリードの会話の「エージェント」のボタンで選び直すと、作れます`,
    );
  }

  // next に変えるとオフになる AI を返す。
  turnedOff(next: AISettings): readonly model.AI[] {
    return this.enabled().filter((ai) => !next[ai].enabled);
  }

  // next に変えるとオンになる AI を返す。
  turnedOn(next: AISettings): readonly model.AI[] {
    return next.enabled().filter((ai) => !this[ai].enabled);
  }

  // モデルが対応しないエフォートを「既定」に戻したコピーを返す。lists は AI ごとのモデルの一覧。
  fit(lists: Readonly<Record<model.AI, readonly model.Model[]>>): AISettings {
    const choice = (c: model.Choice) => model.fit(c, lists[c.ai]);
    const use = (ai: model.AI): AIUse => {
      const { enabled, model: id, effort } = this[ai];
      return { enabled, model: id, effort: choice(new model.Choice({ ai, model: id, effort })).effort };
    };
    return new AISettings({
      ...this,
      claude: use("claude"),
      openai: use("openai"),
      lead: choice(this.lead),
      agent: choice(this.agent),
    });
  }
}

// 両方がオフか、使用率が 1〜100 の整数でなければ ValidationError を投げる。
// 初期値の AI がオフなら、もう一方の「既定」に直す。
export function newAISettings(init: AIInit): AISettings {
  const on = model.ais.find((ai) => init[ai].enabled);
  if (on === undefined) throw new ValidationError("使う AI を 1 つ以上オンにしてください");
  if (!Number.isInteger(init.threshold) || init.threshold < 1 || init.threshold > 100) {
    throw new ValidationError("使用率の閾値は 1〜100 の整数で指定してください");
  }
  const usable = (c: model.Choice) =>
    init[c.ai].enabled ? c : new model.Choice({ ai: on, model: undefined, effort: "" });
  return create({ ...init, lead: usable(init.lead), agent: usable(init.agent) });
}

// 何も変えていない設定。
export const defaultAISettings: AISettings = create({
  claude: { enabled: true, model: undefined, effort: "" },
  openai: { enabled: false, model: undefined, effort: "" },
  lead: model.defaultChoice,
  agent: model.defaultChoice,
  preferred: "claude",
  threshold: 80,
});
