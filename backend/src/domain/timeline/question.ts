// 利用者への質問(AskUserQuestion)(Go の internal/domain/timeline/question.go に当たる)。
import { ValidationError } from "../errors";
import { isSpace } from "../isspace";
import type { Maybe } from "../maybe";
import { readArray, readBoolean, readObject, readString } from "./decode";

// 利用者に質問する道具の名前。許可確認として届くが、許可ではなく答えを返す。
const askTool = "AskUserQuestion";
// 許可確認を拒否したときに CLI へ返す理由。
const denyText = "利用者が拒否しました";
// 質問に答えないときに CLI へ返す理由(Agent SDK の文書の例と同じ文言)。
const declineText = "User declined";

// 質問の選択肢。
export type Option = {
  readonly label: string;
  readonly description: string;
};

// AskUserQuestion の 1 つの質問。text は答えを返すときのキーになる。
export type Question = {
  readonly text: string;
  readonly header: string;
  readonly multiSelect: boolean;
  readonly options: readonly Option[];
};

const unreadable = { ok: false } as const;

// AskUserQuestion の入力から質問を読む。
// ほかの道具、形の合わない入力、質問が無い、文の空な質問や同じ文の質問があるときは ok が false(普通の許可確認として扱う)。
// 答えは質問の文をキーにして返すので、文が空や重複では答えを返せない。
export function parseQuestions(toolName: string, input: unknown): Maybe<readonly Question[]> {
  if (toolName !== askTool) return unreadable;
  const root = readObject(input);
  if (!root.ok) return unreadable;
  const rows = readArray(root.value["questions"]);
  if (!rows.ok || rows.value.length === 0) return unreadable;
  const qs: Question[] = [];
  const seen = new Set<string>();
  for (const row of rows.value) {
    const q = readQuestion(row);
    if (!q.ok || q.value.text === "" || seen.has(q.value.text)) return unreadable;
    seen.add(q.value.text);
    qs.push(q.value);
  }
  return { ok: true, value: qs };
}

function readQuestion(value: unknown): Maybe<Question> {
  const row = readObject(value);
  if (!row.ok) return unreadable;
  const text = readString(row.value["question"]);
  const header = readString(row.value["header"]);
  const multiSelect = readBoolean(row.value["multiSelect"]);
  const optionRows = readArray(row.value["options"]);
  if (!text.ok || !header.ok || !multiSelect.ok || !optionRows.ok) return unreadable;
  const options: Option[] = [];
  for (const o of optionRows.value) {
    const option = readObject(o);
    if (!option.ok) return unreadable;
    const label = readString(option.value["label"]);
    const description = readString(option.value["description"]);
    if (!label.ok || !description.ok) return unreadable;
    options.push({ label: label.value, description: description.value });
  }
  return { ok: true, value: { text: text.value, header: header.value, multiSelect: multiSelect.value, options } };
}

// 質問への答えを返すときの updatedInput(元の入力に answers を足したもの)を返す。
// answers のキーは質問の文、値は答え。どの質問にも空でない答えが要り、知らない質問への答えは受けない。
// 質問として読めない入力と、答えが合わないときは ValidationError を投げる。
export function answeredInput(toolName: string, input: unknown, answers: ReadonlyMap<string, string>): unknown {
  const qs = parseQuestions(toolName, input);
  if (!qs.ok) {
    throw new ValidationError("質問ではない確認には答えられません");
  }
  const asked = new Set<string>();
  for (const q of qs.value) {
    asked.add(q.text);
    if ([...(answers.get(q.text) ?? "")].every(isSpace)) {
      throw new ValidationError(`「${q.text}」に答えてください`);
    }
  }
  for (const text of answers.keys()) {
    if (!asked.has(text)) {
      throw new ValidationError(`「${text}」という質問はありません`);
    }
  }
  // 元の入力の知らない項目も落とさないよう、質問の型に読み直さずに answers だけを足す
  const fields = readObject(input);
  if (!fields.ok) {
    throw new ValidationError("質問の入力が読めません");
  }
  return { ...fields.value, answers: Object.fromEntries(answers) };
}

// 許可確認を拒否したときに CLI へ返す理由。質問には、答えなかったことを表す文言を返す。
export function denyMessage(toolName: string): string {
  return toolName === askTool ? declineText : denyText;
}
