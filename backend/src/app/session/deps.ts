// Manager が使うもの。Manager が受け取り、エージェント 1 体ごとの部品(session.ts から先)に渡す。
import type * as agent from "../../domain/agent/agent";
import type * as model from "../../domain/model/model";
import type * as task from "../../domain/task/task";
import type { Publisher } from "../events";
import type { Adapter, StartOptions } from "./cli";
import type {
  AgentStore,
  AppliedStore,
  AttachmentStore,
  CommandStore,
  ContextStore,
  ModelStore,
  Outbox,
  SettingsReader,
  TimelineRepository,
} from "./repository";

// SpecFunc はエージェントを起動するときの指定を組む。resume と resumeAt は Runner が入れる。
// 投げたら起動せず、prepare の失敗と同じく stopped に戻して投げ直す。
export type SpecFunc = (t: task.Task, a: agent.Member, signal?: AbortSignal) => Promise<StartOptions>;

// ConfigRoots は、Claude で動かすエージェントの Claude Code に設定を読ませる「設定の写し」を用意する。実装は infra/configroot。
export interface ConfigRoots {
  // prepare は a の写しを作り直す。中身は、最初に作ったときに控えたコミットのもの。
  prepare(a: agent.Agent, signal?: AbortSignal): Promise<void>;
}

export type Deps = {
  // AI ごとの、会話を動かすアダプター。
  readonly clis: Readonly<Record<model.AI, Adapter>>;
  readonly agents: AgentStore;
  readonly settings: SettingsReader;
  readonly timeline: TimelineRepository;
  readonly outbox: Outbox;
  readonly publisher: Publisher;
  readonly commands: CommandStore;
  readonly models: ModelStore;
  readonly attachments: AttachmentStore;
  readonly applied: AppliedStore;
  readonly contexts: ContextStore;
  readonly configRoots: ConfigRoots;
  readonly spec: SpecFunc;
  readonly now: () => Date;
  // 利用者の発言に付ける ID(UUID)を採番する。
  readonly newMessageID: () => string;
  // AI ごとの、動いているプロセスが無いときに、使用率を取るためだけに CLI を起動する指定。
  readonly probes: Readonly<Record<model.AI, StartOptions>>;
};
