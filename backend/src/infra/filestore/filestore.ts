// 保存のパッケージの窓口(Go の internal/infra/filestore に当たる。Go に filestore.go は無いので窓口だけのファイル)。
// アプリの状態(state.json)、エージェントごとの記録(events/*.jsonl)、最後に取れたコマンドの一覧(commands.json)をファイルに保存する。
// 行の型(xxxRow)と読み書きの補助はパッケージの中だけで使うので出さない。
export { CommandsRepository } from "./commands";
export { OutboxRepository } from "./outbox";
export { SettingsRepository } from "./settings";
export { type FileOps, open, Store } from "./store";
export { TaskRepository } from "./task";
export { TimelineRepository } from "./timeline";
export { WorkspaceRepository } from "./workspace";
