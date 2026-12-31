// 相手に渡すタスクの一覧を作るために、この PC のタスクを読む境界の型。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";
import type * as workspace from "../../domain/workspace/workspace";

export interface Catalog {
  workspaces(): Promise<readonly workspace.Workspace[]>;
  tasks(): Promise<readonly task.Task[]>;
  status(id: agent.ID): agent.Status;
}
