// 相手に渡すタスクの一覧と会話を読み、相手から届いた文を渡すための境界の型。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";
import type * as timeline from "../../domain/timeline/timeline";
import type * as workspace from "../../domain/workspace/workspace";
import type { Incoming, Received } from "../session/session";

export interface Catalog {
  workspaces(): Promise<readonly workspace.Workspace[]>;
  tasks(): Promise<readonly task.Task[]>;
  status(id: agent.ID): agent.Status;
  timeline(id: agent.ID): Promise<readonly timeline.Item[]>;
  // 記録していなければ投げる
  send(id: agent.ID, m: Incoming): Promise<Received>;
  // 記録を読めなければ投げる
  hasMessage(id: agent.ID, messageID: string): Promise<boolean>;
}
