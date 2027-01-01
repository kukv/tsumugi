// 相手に渡すタスクの一覧と会話を作るために、この PC のタスクと会話を読む境界の型。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";
import type * as timeline from "../../domain/timeline/timeline";
import type * as workspace from "../../domain/workspace/workspace";

export interface Catalog {
  workspaces(): Promise<readonly workspace.Workspace[]>;
  tasks(): Promise<readonly task.Task[]>;
  status(id: agent.ID): agent.Status;
  timeline(id: agent.ID): Promise<readonly timeline.Item[]>;
}
