import type { AgentStatus } from "../api/client";

// 通知から開く会話と、その返事待ちの確認
export type OpenTarget = { taskId: string; agentId: string; requestId: string };

// bun が出すイベント。中身は ID と種類だけ。open 以外は、画面がクエリを無効化して取り直す。
// task はタスクの形(エージェントの増減)か表示名が変わったこと、open は通知が押されたこと、
// activities はエージェントが動かしているサブエージェントかプロセスが変わったこと、
// remote はリモート接続の接続コード、許可を待つ相手、覚えた相手のどれかが変わったこと
// (入れた側が相手の許可を待ち始めたときと、待つのを終えたときも出る)、
// remoteTasks はつないだ相手のタスクの一覧が、remoteTimeline はつないだ相手の会話が変わったこと(agentId は相手の PC のもの)
export type AgentEvent =
  | { type: "event"; agentId: string; kind: string }
  | { type: "status"; agentId: string; status: AgentStatus }
  | { type: "activities"; agentId: string }
  | { type: "task"; taskId: string }
  | { type: "remote" }
  | { type: "remoteTasks"; peerId: string }
  | { type: "remoteTimeline"; peerId: string; agentId: string }
  | ({ type: "open" } & OpenTarget);

// 購読を始め、やめる関数を返す
export type ConnectAgentEvents = (onEvent: (e: AgentEvent) => void) => () => void;

// 何も購読しない(テストと Storybook 向け)
export const noopEvents: ConnectAgentEvents = () => () => {};
