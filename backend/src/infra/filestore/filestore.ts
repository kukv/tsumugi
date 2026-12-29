// 保存のパッケージの窓口(窓口だけのファイル)。
// アプリの状態(state.json)、エージェントごとの記録(events/*.jsonl)、最後に取れたコマンドの一覧(commands.json)、
// 実際に使われたモデルとエフォートの記録(applied.json)、
// エージェントごとの最後に取れたコンテキストの使用率(contexts/*.json)、
// リモート接続のオンオフ(remote.json)と、別の PC とつなぐ鍵と覚えた相手(remote/)をファイルに保存する。
// 行のスキーマ(xxxRow)と読み書きの補助はパッケージの中だけで使うので出さない。
export { AppliedRepository } from "./applied";
export { CommandsRepository } from "./commands";
export { ContextsRepository } from "./contexts";
export { OutboxRepository } from "./outbox";
export { RemoteRepository } from "./remote";
export { RemotePeersRepository } from "./remotepeers";
export { SettingsRepository } from "./settings";
export type { FileOps } from "./files";
export { open, Store } from "./store";
export { TaskRepository } from "./task";
export { TimelineRepository } from "./timeline";
export { WorkspaceRepository } from "./workspace";
