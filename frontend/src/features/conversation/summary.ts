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

// 道具の入力(JSON の文字列)の、名前が key の文字列の値。無ければ空
export function inputValue(input: string, key: string): string {
  try {
    const value = (JSON.parse(input) as Record<string, unknown> | null)?.[key];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

// 1 行にして長いものは切る
export function head(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > headLength ? `${line.slice(0, headLength)}…` : line;
}

// たたんだ作業の要約に使う入力の頭。1 行にして長いものは切る
export function inputHead(input: string): string {
  return head(inputText(input));
}

// 作業の 1 行の頭。やり取りの行(バックエンドが peer と text を付ける)は相手と本文の頭、ほかは入力の頭。
// 相手の無いやり取り(引き継ぎ)は、前に空白を付けず本文の頭だけ
export function toolHead(tool: ToolView): string {
  if (tool.text === "") return inputHead(tool.input);
  return tool.peer === "" ? head(tool.text) : `${tool.peer} ${head(tool.text)}`;
}

// たたんだ作業の要約。道具の表示の名前(バックエンドが決める label)と行の頭を ・ でつなぐ
export function workSummary(tools: ToolView[]): string {
  return tools.map((t) => `${t.label} ${toolHead(t)}`.trim()).join(" ・ ");
}

// 入力の全体を読みやすくしたもの。JSON なら字下げし、読めなければ元の文字列
export function inputPretty(input: string): string {
  try {
    return JSON.stringify(JSON.parse(input), null, 2);
  } catch {
    return input;
  }
}
