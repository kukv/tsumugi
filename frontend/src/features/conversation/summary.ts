import type { ToolView } from "../../api/client";

const headLength = 60;

// 道具の入力(JSON の文字列)から、人が読む部分を取り出す。
// オブジェクトなら最初の文字列の値(command、file_path など)、空のオブジェクトなら空(ws_ls など入力の無い道具)、
// 読めないか見つからなければ元の文字列
export function inputText(input: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return input;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return input;
  if (Object.keys(parsed).length === 0) return "";
  const first = Object.values(parsed).find((v): v is string => typeof v === "string");
  return first ?? input;
}

// たたんだ作業の要約に使う入力の頭。1 行にして長いものは切る
export function inputHead(input: string): string {
  const line = inputText(input).replace(/\s+/g, " ").trim();
  return line.length > headLength ? `${line.slice(0, headLength)}…` : line;
}

// たたんだ作業の要約。道具の表示の名前(Go が決める label)と入力の頭を ・ でつなぐ
export function workSummary(tools: ToolView[]): string {
  return tools.map((t) => `${t.label} ${inputHead(t.input)}`.trim()).join(" ・ ");
}

// 入力の全体を読みやすくしたもの。JSON なら字下げし、読めなければ元の文字列
export function inputPretty(input: string): string {
  try {
    return JSON.stringify(JSON.parse(input), null, 2);
  } catch {
    return input;
  }
}
