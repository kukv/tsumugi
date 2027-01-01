// 別の PC の tsumugi とつなぐときの決まり。接続コード、相手のアドレス、通信の 1 通と番号、許可、覚えている相手、
// 相手に渡すタスクの一覧と会話を持つ。
export * from "./address";
export * from "./approval";
export * from "./code";
export * from "./parts";
export * from "./peer";
export {
  checkAgentID,
  checkSend,
  cleanName,
  isSend,
  maxSendLength,
  type Message,
  type Negotiated,
  negotiate,
  type Operation,
  operations,
  parseMessage,
  protocols,
  type RefusedReason,
} from "./protocol";
export * from "./tasks";
export * from "./timeline";
