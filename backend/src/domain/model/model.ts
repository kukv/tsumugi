// 会話で使う AI、モデル、エフォート。
import type * as agent from "../agent/agent";
import { quote, ValidationError } from "../errors";

// 会話を動かす AI。
export type AI = "claude" | "openai";

// 全部の AI。
export const ais: readonly AI[] = ["claude", "openai"];

export function parseAI(raw: string): AI {
  switch (raw) {
    case "claude":
    case "openai":
      return raw;
  }
  throw new ValidationError(`AI ${quote(raw)} が正しくありません`);
}

// 画面での名前。
export function label(ai: AI): string {
  switch (ai) {
    case "claude":
      return "Claude";
    case "openai":
      return "OpenAI";
    default:
      return ai satisfies never;
  }
}

// AI を動かす CLI の名前。会話に残す知らせに使う。
export function cliName(ai: AI): string {
  switch (ai) {
    case "claude":
      return "Claude Code";
    case "openai":
      return "Codex";
    default:
      return ai satisfies never;
  }
}

let createID: (value: string) => ID;

// CLI に渡すモデルの名前。
export class ID {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    createID = (value) => new ID(value);
  }

  toString(): string {
    return this.value;
  }

  equals(other: ID): boolean {
    return this.value === other.value;
  }
}

// CLI の引数に渡すので、空白・制御文字と、オプションに見える先頭の「-」を断る。
export function newID(raw: string): ID {
  if (!/^[^\s\x00-\x1f\x7f-\x9f-][^\s\x00-\x1f\x7f-\x9f]*$/u.test(raw)) {
    throw new ValidationError(`モデル ${quote(raw)} が正しくありません`);
  }
  return createID(raw);
}

// 空は「既定」(undefined)。
export function parseID(raw: string): ID | undefined {
  return raw === "" ? undefined : newID(raw);
}

// エフォートの段階。"" は「既定」。
export type Effort = "" | "low" | "medium" | "high" | "xhigh" | "max";

// 選べる段階。低い順。
export const efforts: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function parseEffort(raw: string): Effort {
  const found = (["", ...efforts] as const).find((e) => e === raw);
  if (found === undefined) throw new ValidationError(`エフォート ${quote(raw)} が正しくありません`);
  return found;
}

// 選べるモデル。efforts は対応する段階(空なら、エフォートを選べない)。
export class Model {
  readonly id: ID;
  readonly name: string;
  readonly efforts: readonly Effort[];

  constructor(init: { readonly id: ID; readonly name: string; readonly efforts: readonly Effort[] }) {
    this.id = init.id;
    this.name = init.name;
    this.efforts = init.efforts;
  }
}

// 選んだ AI、モデル、エフォート。model の undefined は「既定」(利用者の普段の設定で動く)。
export class Choice {
  readonly ai: AI;
  readonly model: ID | undefined;
  readonly effort: Effort;

  constructor(init: { readonly ai: AI; readonly model: ID | undefined; readonly effort: Effort }) {
    this.ai = init.ai;
    this.model = init.model;
    this.effort = init.effort;
  }

  equals(other: Choice): boolean {
    return this.ai === other.ai && sameID(this.model, other.model) && this.effort === other.effort;
  }

  // next に変えると、選んでいたものが「既定」に戻るかを返す。
  // 動いている claude には利用者の普段の設定に戻す手段が無いので、戻すには起動し直す。
  resets(next: Choice): boolean {
    return (this.model !== undefined && next.model === undefined) || (this.effort !== "" && next.effort === "");
  }
}

// どちらも「既定」か、同じモデルかを返す。
function sameID(a: ID | undefined, b: ID | undefined): boolean {
  return a === undefined || b === undefined ? a === b : a.equals(b);
}

// これから作るエージェント用の選択。auto は、作るときに使用率を見て AI を選ぶ。
export type SpawnChoice = Choice | "auto";

// 何も選んでいない値。
export const defaultChoice: Choice = new Choice({ ai: "claude", model: undefined, effort: "" });

// claude の一覧で、Claude Code の初期のモデルを指す行。
const cliDefault = "default";

// 画面で選ぶ一覧の 1 行。id の undefined は「既定」。
export type Option = {
  readonly id: ID | undefined;
  readonly name: string;
  readonly efforts: readonly Effort[];
};

// 画面で選ぶ一覧。先頭に「既定」を置く。「既定」はどのモデルになるか分からないので、全部の段階を選べる。
// claude の default の行は、「既定」と紛れるので除く。
export function options(list: readonly Model[]): readonly Option[] {
  const own: Option = { id: undefined, name: "既定", efforts };
  return [own, ...list.filter((m) => m.id.toString() !== cliDefault)];
}

// id が一覧にあるかを返す。一覧がまだ取れていなければ(空)、確かめられないのであるとみなす。
export function isListed(id: ID, list: readonly Model[]): boolean {
  return list.length === 0 || options(list).some((x) => sameID(x.id, id));
}

// モデルが対応しないエフォートを「既定」に戻す。list は c の AI のもの。一覧に無いモデルは、対応が分からないので変えない。
export function fit(c: Choice, list: readonly Model[]): Choice {
  const m = options(list).find((x) => sameID(x.id, c.model));
  if (m === undefined || c.effort === "" || m.efforts.includes(c.effort)) return c;
  return new Choice({ ai: c.ai, model: c.model, effort: "" });
}

// base に、指定されたモデルとエフォートを重ねる。指定していない(undefined)項目は base のまま。list は base の AI のもの。
// 指定されたモデルが一覧に無いか、指定されたエフォートにモデルが対応しなければ、選べるものを添えた ValidationError を投げる。
// 一覧がまだ取れていなければ(空)、確かめずにそのまま使う。指定していないエフォートが合わなければ「既定」に戻す。
export function override(
  base: Choice,
  asked: { readonly model: ID | undefined; readonly effort: Effort | undefined },
  list: readonly Model[],
): Choice {
  const next = new Choice({ ai: base.ai, model: asked.model ?? base.model, effort: asked.effort ?? base.effort });
  const found = options(list).find((x) => sameID(x.id, next.model));
  if (asked.model !== undefined && found === undefined && list.length > 0) {
    const names = options(list).flatMap((x) => (x.id === undefined ? [] : [`${x.id.toString()}（${x.name}）`]));
    throw new ValidationError(
      `${label(base.ai)} に ${quote(asked.model.toString())} というモデルはありません。選べるのは ${names.join("、")} です`,
    );
  }
  if (asked.effort !== undefined && found !== undefined && !found.efforts.includes(asked.effort)) {
    const able = found.efforts.length === 0 ? "エフォートは選べません" : `選べるのは ${found.efforts.join("、")} です`;
    throw new ValidationError(`${found.name} はエフォート ${asked.effort} に対応していません。${able}`);
  }
  return fit(next, list);
}

// 実際に使われるモデルとエフォート。「既定」の中身を見せるために使う。
// name は表示名。effort はエフォートに対応しないモデルでは空。
export type Applied = {
  readonly name: string;
  readonly effort: Effort;
};

// あるエージェントが、choice を選んで動いたときの Applied。
export type AppliedRecord = {
  readonly agent: agent.ID;
  readonly choice: Choice;
  readonly applied: Applied;
};

// 覚えておく件数。
const maxRecords = 200;

// r を先頭(新しい順)に足す。同じエージェントの前のものは除き、古いものから捨てる。
export function remember(list: readonly AppliedRecord[], r: AppliedRecord): readonly AppliedRecord[] {
  return [r, ...list.filter((x) => !x.agent.equals(r.agent))].slice(0, maxRecords);
}

// id が choice で動くときの値を、同じ choice で動いた記録(新しい順)から選ぶ。
// id の記録を優先し、無ければほかのエージェントの一番新しいものを使う(リポの設定が違えば、実際とずれうる)。
export function appliedOf(list: readonly AppliedRecord[], id: agent.ID, choice: Choice): Applied | undefined {
  const same = list.filter((r) => r.choice.equals(choice));
  const found = same.find((r) => r.agent.equals(id)) ?? same[0];
  return found?.applied;
}
