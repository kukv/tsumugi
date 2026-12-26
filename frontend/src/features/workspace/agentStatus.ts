import type { AgentView } from "../../api/client";

// エージェントの状態(AgentView.status)の表示の文言。知らない値はそのまま出す
const labels: Record<string, string> = {
  idle: "待機中",
  starting: "作業中",
  working: "作業中",
  waiting: "返事待ち",
  stopped: "停止中",
};

export function statusLabel(status: string): string {
  return labels[status] ?? status;
}

// リードの名前(バックエンドの timeline.fromOrchestrator と fromLegacyOrchestrator。ItemView.from / to にもこの名前で入る。
// orchestrator は古い記録に残る前の名前)と、その表示
const leadNames = ["lead", "orchestrator"];
export function isLeadName(name: string): boolean {
  return leadNames.includes(name);
}
export const orchestratorLabel = "オーケストレーター";

// アプリ自身が送り手のときの名前。user の message でこの名前なら、人の発言でなくアプリの知らせ
export const appSender = "@tsumugi";

// アプリが利用者に向けて残す知らせの送り手
export const appToUserSender = "@tsumugi:user";

// 送り手・宛先の名前(ItemView.from / to)の表示。エージェントの名前は lead と orchestrator にならない(バックエンドが <owner>-<name> にする)
export function displayName(name: string): string {
  return isLeadName(name) ? orchestratorLabel : name;
}

// エージェント(オーケストレーターを含む)の表示の名前
export function agentLabel(agent: AgentView): string {
  return agent.role === "orchestrator" ? orchestratorLabel : agent.name;
}
