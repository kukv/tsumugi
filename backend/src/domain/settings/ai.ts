// AI の設定。使う AI、新しいタスクの初期値、AI を自動で選ぶときの値。
import { ConflictError, ValidationError } from "../errors";
import * as model from "../model/model";
import * as work from "../work/work";

// モデルとエフォートの組。どちらも「既定」を選べる。
export type ModelUse = {
  readonly model: model.ID | undefined;
  readonly effort: model.Effort;
};

// 1 つの AI の設定。model と effort は、この AI で作るエージェント用(AI だけが決まっているときに使う)。
// kinds は、画面の選択が自動のときに使う、作業の種類ごとの値。「既定」は model と effort を使う。
export type AIUse = ModelUse & {
  readonly enabled: boolean;
  readonly kinds: Readonly<Record<work.Kind, ModelUse>>;
};

// どの種類も「既定」の表。
export const defaultKinds: AIUse["kinds"] = work.byKind(() => ({ model: undefined, effort: "" }));

// 作るエージェントの AI の決まり方。
export type SpawnAI =
  // リードが指定した
  | { readonly kind: "asked"; readonly ai: model.AI }
  // 画面で選んである
  | { readonly kind: "chosen"; readonly ai: model.AI }
  // 自動で、オンの AI が 1 つなので、それに決まる
  | { readonly kind: "only"; readonly ai: model.AI }
  // 自動で、使用率を見て選ぶ
  | { readonly kind: "usage" };

// 作るエージェントについて、リードが渡したもの。undefined は「渡していない」。
export type SpawnAsk = {
  readonly kind: work.Kind | undefined;
  readonly model: model.ID | undefined;
  readonly effort: model.Effort | undefined;
};

// 作るエージェントの選択。lost は、使うはずだった表のモデルが一覧に無く、「既定」にしたか。
export type Spawn = { readonly choice: model.Choice; readonly lost: boolean };

// AISettings の組み立てに使う値。
export type AIInit = {
  readonly claude: AIUse;
  readonly openai: AIUse;
  readonly lead: model.Choice;
  readonly agent: model.SpawnChoice;
  readonly preferred: model.AI;
  readonly threshold: number;
};

let create: (init: AIInit) => AISettings;

export class AISettings {
  readonly claude: AIUse;
  readonly openai: AIUse;
  // 新しいタスクの、リードと、これから作るエージェントの初期値。自動のほかは、オンの AI を指す。
  readonly lead: model.Choice;
  readonly agent: model.SpawnChoice;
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

  // これから作るエージェントの AI を決める。asked はリードが指定した AI、chosen は画面の選択。
  // 指定した AI か、画面で選んだ AI がオフなら ConflictError(画面のほうには選び直し方を添える)。エージェントを作る前に呼ぶ。
  spawnAI(asked: model.AI | undefined, chosen: model.SpawnChoice): SpawnAI {
    if (asked !== undefined) {
      this.requireEnabled(asked);
      return { kind: "asked", ai: asked };
    }
    if (chosen === "auto") {
      const [first, ...rest] = this.enabled();
      return first !== undefined && rest.length === 0 ? { kind: "only", ai: first } : { kind: "usage" };
    }
    if (this[chosen.ai].enabled) return { kind: "chosen", ai: chosen.ai };
    throw new ConflictError(
      `これから作るエージェントの AI(${model.label(chosen.ai)})がオフです。利用者がリードの会話の「エージェント」のボタンで選び直すと、作れます`,
    );
  }

  // AI が ai に決まったときの、エージェントの選択。土台に、asked のモデルとエフォートを重ねる。list は ai のモデルの一覧。
  // 土台は、画面で同じ AI を選んでいればその選択、違えば設定のその AI の値、自動なら表の asked.kind の値。
  // 使えない指定は ValidationError(model.override と同じ)。
  spawn(ai: model.AI, chosen: model.SpawnChoice, asked: SpawnAsk, list: readonly model.Model[]): Spawn {
    if (chosen !== "auto" && chosen.ai === ai) {
      return { choice: model.override(chosen, asked, list), lost: false };
    }
    const row = chosen === "auto" && asked.kind !== undefined ? this[ai].kinds[asked.kind] : undefined;
    const gone = row?.model !== undefined && !model.isListed(row.model, list);
    const base = this.kindChoice(ai, gone ? undefined : row);
    return { choice: model.override(base, asked, list), lost: gone && asked.model === undefined };
  }

  // 表の 1 行が指す選択。モデルが「既定」なら AI の値のモデルを使い、エフォートも「既定」なら AI の値のエフォートを使う。
  // モデルを選んだ行のエフォートの「既定」は、そのまま(AI の値のエフォートは、別のモデルに合わせたものなので)。
  private kindChoice(ai: model.AI, row: ModelUse | undefined): model.Choice {
    const own = this[ai];
    if (row?.model !== undefined) return new model.Choice({ ai, ...row });
    return new model.Choice({ ai, model: own.model, effort: row?.effort || own.effort });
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
      const { enabled, model: id, effort, kinds } = this[ai];
      const fitted = (m: model.ID | undefined, e: model.Effort) =>
        choice(new model.Choice({ ai, model: m, effort: e })).effort;
      return {
        enabled,
        model: id,
        effort: fitted(id, effort),
        // モデルが「既定」の行は、AI の値のモデルで使う
        kinds: work.byKind((k) => ({ model: kinds[k].model, effort: fitted(kinds[k].model ?? id, kinds[k].effort) })),
      };
    };
    return new AISettings({
      ...this,
      claude: use("claude"),
      openai: use("openai"),
      lead: choice(this.lead),
      agent: this.agent === "auto" ? "auto" : choice(this.agent),
    });
  }
}

// 両方がオフか、使用率が 1〜100 の整数でなければ ValidationError を投げる。
// 初期値の AI がオフなら、もう一方の「既定」に直す。自動は、オンの AI が 1 つでもそのまま残す。
export function newAISettings(init: AIInit): AISettings {
  const on = model.ais.find((ai) => init[ai].enabled);
  if (on === undefined) throw new ValidationError("使う AI を 1 つ以上オンにしてください");
  if (!Number.isInteger(init.threshold) || init.threshold < 1 || init.threshold > 100) {
    throw new ValidationError("使用率の閾値は 1〜100 の整数で指定してください");
  }
  const usable = (c: model.Choice) =>
    init[c.ai].enabled ? c : new model.Choice({ ai: on, model: undefined, effort: "" });
  return create({ ...init, lead: usable(init.lead), agent: init.agent === "auto" ? "auto" : usable(init.agent) });
}

// 何も変えていない設定。
export const defaultAISettings: AISettings = create({
  claude: { enabled: true, model: undefined, effort: "", kinds: defaultKinds },
  openai: { enabled: false, model: undefined, effort: "", kinds: defaultKinds },
  lead: model.defaultChoice,
  agent: model.defaultChoice,
  preferred: "claude",
  threshold: 80,
});
