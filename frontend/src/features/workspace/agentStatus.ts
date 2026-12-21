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
