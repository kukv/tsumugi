import type { AgentView } from "../../api/client";

// エージェントの状態(AgentView.status)の表示の文言。知らない値はそのまま出す
const labels: Record<string, string> = {
  idle: "待機中",
  starting: "作業中",
  working: "作業中",
  waiting: "返事待ち",
  stopped: "停止中",
  terminal: "ターミナルで操作中",
};

export function statusLabel(status: string): string {
  return labels[status] ?? status;
}

// オーケストレーターの名前(Go の timeline.FromOrchestrator。ItemView.from / to にもこの名前で入る)と、その表示
export const orchestratorName = "orchestrator";
export const orchestratorLabel = "オーケストレーター";

// アプリ自身が送り手のときの名前(Go の timeline.FromApp)。user の message でこの名前なら、人の発言でなくアプリの知らせ
export const appSender = "@tsumugi";

// アプリが利用者に向けて残す知らせの送り手(Go の timeline.FromAppToUser)
export const appToUserSender = "@tsumugi:user";

// 送り手・宛先の名前(ItemView.from / to)の表示。エージェントの名前は orchestrator にならない(Go が <owner>-<name> にする)
export function displayName(name: string): string {
  return name === orchestratorName ? orchestratorLabel : name;
}

// エージェント(オーケストレーターを含む)の表示の名前
export function agentLabel(agent: AgentView): string {
  return agent.role === "orchestrator" ? orchestratorLabel : agent.name;
}
