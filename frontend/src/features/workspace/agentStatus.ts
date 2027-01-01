import type { AgentStatus, AgentView } from "../../api/client";

// エージェントを動かしている CLI の表示の名前
export const cliName = "Claude";

// エージェントの状態(AgentView.status)と、タスクの状態(完了は done)の表示の文言
const labels: Record<AgentStatus | "done", string> = {
  idle: "待機中",
  starting: "作業中",
  working: "作業中",
  waiting: "対応待ち",
  stopped: "停止中",
  done: "完了",
};

export function statusLabel(status: AgentStatus | "done"): string {
  return labels[status];
}

// リードの名前(バックエンドの timeline.fromLead と fromLegacyLead。ItemView.from / to にもこの名前で入る。
// orchestrator は古い記録に残る前の名前)と、その表示
const leadNames = ["lead", "orchestrator"];
export function isLeadName(name: string): boolean {
  return leadNames.includes(name);
}
export const leadLabel = "リード";

// アプリ自身が送り手のときの名前。user の message でこの名前なら、人の発言でなくアプリの知らせ
export const appSender = "@tsumugi";

// アプリが利用者に向けて残す知らせの送り手
export const appToUserSender = "@tsumugi:user";

// 送り手・宛先の名前(ItemView.from / to と ToolView.peer)の表示。agents(同じタスクのエージェント)にいれば表示名、いなければ名前のまま。
// エージェントの名前は lead と orchestrator にならない(バックエンドが <owner>-<name> にする)
// 相手の PC のエージェント(RemoteAgentView)にも使う。表示名を渡さない版の相手は title が空なので、名前のままにする
export function displayName(name: string, agents: Pick<AgentView, "name" | "title">[]): string {
  if (isLeadName(name)) return leadLabel;
  return agents.find((a) => a.name === name)?.title || name;
}

// エージェント(リードを含む)の表示の名前
export function agentLabel(agent: AgentView): string {
  return agent.role === "lead" ? leadLabel : agent.title;
}
