// ワークスペースの保存。
import type { z } from "zod";
import type * as apptask from "../../app/task/deps";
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
  groups: schema.optionalList(schema.row({ id: schema.text, title: schema.text })),
});
type WorkspaceRow = z.infer<typeof workspaceRow>;

function newWorkspaceRow(w: workspace.Workspace): WorkspaceRow {
  return {
    name: w.name.toString(),
    dir: w.dir.toString(),
    repos: w.repos.map((r) => r.toString()),
    specReview: w.specReview ? undefined : false,
    sandbox: w.sandbox ? undefined : false,
    title: w.title?.toString(),
    groups: schema.unlessEmpty(w.groups.map((g) => ({ id: g.id.toString(), title: g.title.toString() }))),
  };
}

function toDomain(r: WorkspaceRow): workspace.Workspace {
  const name = workspace.newName(r.name);
  const dir = fspath.newAbs(r.dir);
  const repos = r.repos.map((raw) => repo.newPath(raw));
  const title = r.title === undefined ? undefined : workspace.newTitle(r.title);
  const groups = r.groups?.map((g) => ({ id: workspace.parseGroupID(g.id), title: workspace.newGroupTitle(g.title) }));
  return workspace.open(name, dir, repos, r.specReview ?? true, r.sandbox ?? true, title, groups);
}

export const workspaceEntries = schema.entries(workspaceRow, toDomain);

// corrupt は検証に失敗した行のエラーを作る。NotFoundError と取り違えないよう、素の Error に元のエラーを cause で持つ。
export function corrupt(what: string, err: unknown): Error {
  return new Error(`state.json の${what}が壊れています: ${errorText(err)}`, { cause: err });
}

// missing は name の読めるワークスペースが無いときのエラー。読めない行があれば「無い」とせず、壊れていると伝える。
function missing(es: readonly schema.Entry<WorkspaceRow>[], name: workspace.Name): Error {
  const u = schema.unreadableOf(es).find((x) => schema.textOf(x, "name") === name.toString());
  if (u === undefined) return new NotFoundError(`workspace ${name.toString()}`);
  return corrupt(`ワークスペース ${name.toString()}`, new Error(u.reason));
}

// WorkspaceRepository は app/workspace の Repository の実装。
export class WorkspaceRepository implements appworkspace.Repository, apptask.WorkspaceFinder {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  list(): Promise<workspace.Workspace[]> {
    return this.store.view((st) => schema.rowsOf(st.workspaces).map(toDomain));
  }

  unreadable(): Promise<workspace.Unreadable[]> {
    return this.store.view((st) =>
      schema.unreadableOf(st.workspaces).map((u) => ({
        name: schema.textOf(u, "name"),
        title: schema.textOf(u, "title"),
        reason: u.reason,
      })),
    );
  }

  find(name: workspace.Name): Promise<workspace.Workspace> {
    return this.store.view((st) => {
      const row = schema.rowsOf(st.workspaces).find((r) => r.name === name.toString());
      if (row === undefined) throw missing(st.workspaces, name);
      return toDomain(row);
    });
  }

  save(w: workspace.Workspace): Promise<void> {
    const row = newWorkspaceRow(w);
    return this.store.update((st) => schema.put(st.workspaces, row, (r) => r.name === row.name));
  }

  // update は読んでから書くまで store の列を持ち続ける。fn は列の中で呼ばれるため、fn から Store を呼ばない。
  async update(
    name: workspace.Name,
    fn: (cur: workspace.Workspace, all: readonly workspace.Workspace[]) => workspace.Workspace,
  ): Promise<workspace.Workspace> {
    let updated: workspace.Workspace | undefined;
    await this.store.update((st) => {
      const all = schema.rowsOf(st.workspaces).map(toDomain);
      const cur = all.find((w) => w.name.equals(name));
      if (cur === undefined) throw missing(st.workspaces, name);
      const next = fn(cur, all);
      schema.put(st.workspaces, newWorkspaceRow(next), (r) => r.name === name.toString());
      updated = next;
    });
    return updated as workspace.Workspace;
  }

  delete(name: workspace.Name): Promise<void> {
    return this.store.update((st) => {
      const i = st.workspaces.findIndex((e) => "row" in e && e.row.name === name.toString());
      if (i < 0) throw missing(st.workspaces, name);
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
