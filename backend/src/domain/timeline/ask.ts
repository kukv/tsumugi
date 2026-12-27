// 許可確認の通知の文。
import { parseQuestions } from "./question";

// 許可確認を、通知に出す 1 文にする。質問なら 1 つ目の質問の文を出す。
// 道具の入力(コマンドなど)は、秘密の値が混ざりうるので載せない。
export function askText(toolName: string, input: unknown): string {
  const qs = parseQuestions(toolName, input);
  const first = qs.ok ? qs.value[0] : undefined;
  if (first !== undefined) {
    return "質問があります: " + first.text;
  }
  // サンドボックスの外につなぐ許可は、道具の名前でなく、接続の許可として出す(画面のカードと同じ)。
  if (toolName === "SandboxNetworkAccess") {
    return "ネットワーク接続の許可を求めています";
  }
  return toolName + " の実行の許可を求めています";
}
