// 利用者への質問(AskUserQuestion)。
import { ValidationError } from "../errors";
import { isSpace } from "../strings";
import { readArray, readBoolean, readObject, readString } from "./decode";

// 利用者に質問する道具の名前。許可確認として届くが、許可ではなく答えを返す。
export const askTool = "AskUserQuestion";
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

// AskUserQuestion の入力から質問を読む。
// ほかの道具、形の合わない入力、質問が無い、文の空な質問や同じ文の質問があるときは undefined(普通の許可確認として扱う)。
// 答えは質問の文をキーにして返すので、文が空や重複では答えを返せない。
export function parseQuestions(toolName: string, input: unknown): readonly Question[] | undefined {
  if (toolName !== askTool) return undefined;
  const root = readObject(input);
  if (root === undefined) return undefined;
  const rows = readArray(root["questions"]);
  if (rows === undefined || rows.length === 0) return undefined;
  const qs: Question[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const q = readQuestion(row);
    if (q === undefined || q.text === "" || seen.has(q.text)) return undefined;
    seen.add(q.text);
    qs.push(q);
  }
  return qs;
}

function readQuestion(value: unknown): Question | undefined {
  const row = readObject(value);
  if (row === undefined) return undefined;
  const text = readString(row["question"]);
  const header = readString(row["header"]);
  const multiSelect = readBoolean(row["multiSelect"]);
  const optionRows = readArray(row["options"]);
  if (text === undefined || header === undefined || multiSelect === undefined || optionRows === undefined)
    return undefined;
  const options: Option[] = [];
  for (const o of optionRows) {
    const option = readObject(o);
    if (option === undefined) return undefined;
    const label = readString(option["label"]);
    const description = readString(option["description"]);
    if (label === undefined || description === undefined) return undefined;
    options.push({ label, description });
  }
  return { text, header, multiSelect, options };
}

// 質問への答えを返すときの updatedInput(元の入力に answers を足したもの)を返す。
// answers のキーは質問の文、値は答え。どの質問にも空でない答えが要り、知らない質問への答えは受けない。
// 質問として読めない入力と、答えが合わないときは ValidationError を投げる。
export function answeredInput(toolName: string, input: unknown, answers: ReadonlyMap<string, string>): unknown {
  const qs = parseQuestions(toolName, input);
  if (qs === undefined) {
    throw new ValidationError("質問ではない確認には回答できません");
  }
  const asked = new Set<string>();
  for (const q of qs) {
    asked.add(q.text);
    if ([...(answers.get(q.text) ?? "")].every(isSpace)) {
      throw new ValidationError(`「${q.text}」に回答してください`);
    }
  }
  for (const text of answers.keys()) {
    if (!asked.has(text)) {
      throw new ValidationError(`「${text}」という質問はありません`);
    }
  }
  // 元の入力の知らない項目も落とさないよう、質問の型に読み直さずに answers だけを足す
  const fields = readObject(input);
  if (fields === undefined) {
    throw new ValidationError("質問の入力が読めません");
  }
  return { ...fields, answers: Object.fromEntries(answers) };
}

// 許可確認を拒否したときに CLI へ返す理由。質問には、答えなかったことを表す文言を返す。
export function denyMessage(toolName: string): string {
  return toolName === askTool ? declineText : denyText;
}
