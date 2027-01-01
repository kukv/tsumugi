// 許可確認の通知の文。
import { toolWsLaunch, toolWsSpawn } from "./item";
import { parseQuestions } from "./question";

// 許可確認を、通知に出す 1 文にする。質問なら 1 つ目の質問の文を出す。
// 道具の入力(コマンドなど)は、秘密の値が混ざりうるので載せない。
export function askText(toolName: string, input: unknown): string {
  const first = parseQuestions(toolName, input)?.[0];
  if (first !== undefined) {
    return "質問があります: " + first.text;
  }
  // サンドボックスの外につなぐ許可は、道具の名前でなく、接続の許可として出す(画面のカードと同じ)。
  if (toolName === "SandboxNetworkAccess") {
    return "ネットワーク接続の許可を求めています";
  }
  if (toolName === toolWsLaunch) {
    return "アプリの起動の許可を求めています";
  }
  if (toolName === toolWsSpawn) {
    return "エージェントを作る許可を求めています";
  }
  return toolName + " の実行の許可を求めています";
}
