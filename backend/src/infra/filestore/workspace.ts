// ワークスペースの保存。
import type { z } from "zod";
import type * as apptask from "../../app/task/service";
import type * as appworkspace from "../../app/workspace/repository";
import { errorText, NotFoundError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import * as workspace from "../../domain/workspace/workspace";
import * as schema from "./schema";
import type { Store } from "./store";

export const workspaceRow = schema.row({
  name: schema.text,
  dir: schema.text,
  repos: schema.list(schema.text),
  specReview: schema.onlyFalse, // 無い行(前の版)は「要る」
  sandbox: schema.onlyFalse, // 無い行(前の版)は「使う」
  title: schema.optionalText,
});
type WorkspaceRow = z.infer<typeof workspaceRow>;

function newWorkspaceRow(w: workspace.Workspace): WorkspaceRow {
  return {
    name: w.name.toString(),
    dir: w.dir.toString(),
    repos: w.repos.map((r) => r.toString()),
    specReview: w.specReview ? undefined : false,
    sandbox: w.sandbox ? undefined : false,
    title: w.title.toString() || undefined,
  };
}

function toDomain(r: WorkspaceRow): workspace.Workspace {
  const name = workspace.newName(r.name);
  const dir = fspath.newAbs(r.dir);
  const repos = r.repos.map((raw) => repo.newPath(raw));
  const title = r.title === undefined ? workspace.zeroTitle : workspace.newTitle(r.title);
  return workspace.open(name, dir, repos, r.specReview ?? true, r.sandbox ?? true, title);
}

function toDomainOrCorrupt(row: WorkspaceRow): workspace.Workspace {
  try {
    return toDomain(row);
  } catch (e) {
    throw corrupt(`ワークスペース ${row.name}`, e);
  }
}

// corrupt は検証に失敗した行のエラーを作る。NotFoundError と取り違えないよう、素の Error に元のエラーを cause で持つ。
export function corrupt(what: string, err: unknown): Error {
  return new Error(`state.json の${what}が壊れています: ${errorText(err)}`, { cause: err });
}

// WorkspaceRepository は app/workspace の Repository の実装。
export class WorkspaceRepository implements appworkspace.Repository, apptask.WorkspaceFinder {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  list(): Promise<workspace.Workspace[]> {
    return this.store.view((st) => st.workspaces.map(toDomainOrCorrupt));
  }

  find(name: workspace.Name): Promise<workspace.Workspace> {
    return this.store.view((st) => {
      const row = st.workspaces.find((r) => r.name === name.toString());
      if (row === undefined) {
        throw new NotFoundError(`workspace ${name.toString()}`);
      }
      return toDomainOrCorrupt(row);
    });
  }

  save(w: workspace.Workspace): Promise<void> {
    const row = newWorkspaceRow(w);
    return this.store.update((st) => {
      const i = st.workspaces.findIndex((r) => r.name === row.name);
      if (i >= 0) {
        st.workspaces[i] = row;
        return;
      }
      st.workspaces.push(row);
    });
  }

  // update は読んでから書くまで store の列を持ち続ける。fn は列の中で呼ばれるため、fn から Store を呼ばない。
  async update(
    name: workspace.Name,
    fn: (cur: workspace.Workspace, all: readonly workspace.Workspace[]) => workspace.Workspace,
  ): Promise<workspace.Workspace> {
    let updated: workspace.Workspace | undefined;
    await this.store.update((st) => {
      const all = st.workspaces.map(toDomainOrCorrupt);
      const i = all.findIndex((w) => w.name.equals(name));
      const cur = all[i];
      if (cur === undefined) {
        throw new NotFoundError(`workspace ${name.toString()}`);
      }
      const next = fn(cur, all);
      st.workspaces[i] = newWorkspaceRow(next);
      updated = next;
    });
    return updated as workspace.Workspace;
  }

  delete(name: workspace.Name): Promise<void> {
    return this.store.update((st) => {
      const i = st.workspaces.findIndex((r) => r.name === name.toString());
      if (i < 0) {
        throw new NotFoundError(`workspace ${name.toString()}`);
      }
      st.workspaces.splice(i, 1);
    });
  }

  imported(): Promise<boolean> {
    return this.store.view((st) => st.imported);
  }

  markImported(): Promise<void> {
    return this.store.update((st) => {
      st.imported = true;
    });
  }
}
