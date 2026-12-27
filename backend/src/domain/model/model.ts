// タスクで使うモデルとエフォート。
import type * as agent from "../agent/agent";
import { quote, ValidationError } from "../errors";
import type { Maybe } from "../maybe";

let createID: (value: string) => ID;

// claude に渡すモデルの名前。空の値(zeroID)は「既定」(利用者の普段の設定で動く)。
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

  isZero(): boolean {
    return this.value === "";
  }

  equals(other: ID): boolean {
    return this.value === other.value;
  }
}

// 「既定」の値。
export const zeroID: ID = createID("");

// claude の引数に渡すので、空白・制御文字と、オプションに見える先頭の「-」を断る。
export function newID(raw: string): ID {
  if (!/^[^\s\x00-\x1f\x7f-\x9f-][^\s\x00-\x1f\x7f-\x9f]*$/u.test(raw)) {
    throw new ValidationError(`モデル ${quote(raw)} が正しくありません`);
  }
  return createID(raw);
}

// 空は「既定」。
export function parseID(raw: string): ID {
  return raw === "" ? zeroID : newID(raw);
}

// エフォートの段階。"" は「既定」。
export type Effort = "" | "low" | "medium" | "high" | "xhigh" | "max";

export const effortDefault: Effort = "";

// 選べる段階。低い順。
export const efforts: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function isEffortDefault(e: Effort): boolean {
  return e === effortDefault;
}

export function parseEffort(raw: string): Effort {
  const found = [effortDefault, ...efforts].find((e) => e === raw);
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

// タスクで選んだモデルとエフォート。
export class Choice {
  readonly model: ID;
  readonly effort: Effort;

  constructor(init: { readonly model: ID; readonly effort: Effort }) {
    this.model = init.model;
    this.effort = init.effort;
  }

  equals(other: Choice): boolean {
    return this.model.equals(other.model) && this.effort === other.effort;
  }

  // next に変えると、選んでいたものが「既定」に戻るかを返す。
  // 動いている claude には利用者の普段の設定に戻す手段が無いので、戻すには起動し直す。
  resets(next: Choice): boolean {
    return (
      (!this.model.isZero() && next.model.isZero()) || (!isEffortDefault(this.effort) && isEffortDefault(next.effort))
    );
  }
}

// 何も選んでいない値。
export const defaultChoice: Choice = new Choice({ model: zeroID, effort: effortDefault });

// claude の一覧で、Claude Code の初期のモデルを指す行。
const cliDefault = "default";

// 画面で選ぶ一覧。先頭に「既定」を置く。「既定」はどのモデルになるか分からないので、全部の段階を選べる。
// claude の default の行は、「既定」と紛れるので除く。
export function options(list: readonly Model[]): readonly Model[] {
  const own = new Model({ id: zeroID, name: "既定", efforts });
  return [own, ...list.filter((m) => m.id.toString() !== cliDefault)];
}

// モデルが対応しないエフォートを「既定」に戻す。一覧に無いモデルは、対応が分からないので変えない。
export function fit(c: Choice, list: readonly Model[]): Choice {
  const m = options(list).find((x) => x.id.equals(c.model));
  if (m === undefined || isEffortDefault(c.effort) || m.efforts.includes(c.effort)) return c;
  return new Choice({ model: c.model, effort: effortDefault });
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
export function appliedOf(list: readonly AppliedRecord[], id: agent.ID, choice: Choice): Maybe<Applied> {
  const same = list.filter((r) => r.choice.equals(choice));
  const found = same.find((r) => r.agent.equals(id)) ?? same[0];
  return found === undefined ? { ok: false } : { ok: true, value: found.applied };
}
