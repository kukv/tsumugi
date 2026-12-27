import type * as apptask from "../../app/task/service";
// ワークスペースの保存。
import type * as appworkspace from "../../app/workspace/repository";
import { NotFoundError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import * as workspace from "../../domain/workspace/workspace";
import { message } from "../proc/proc";
import * as decode from "./decode";
import type { Store } from "./store";

export type WorkspaceRow = {
  name: string;
  dir: string;
  repos: string[];
  specReview: boolean; // false のときだけ書く。無い行(前の版)は true
  sandbox: boolean; // false のときだけ書く。無い行(前の版)は true
};

function newWorkspaceRow(w: workspace.Workspace): WorkspaceRow {
  return {
    name: w.name.toString(),
    dir: w.dir.toString(),
    repos: w.repos.map((r) => r.toString()),
    specReview: w.specReview,
    sandbox: w.sandbox,
  };
}

export function encodeWorkspaceRow(r: WorkspaceRow): Record<string, unknown> {
  const out: Record<string, unknown> = { name: r.name, dir: r.dir, repos: r.repos };
  if (!r.specReview) out["specReview"] = false;
  if (!r.sandbox) out["sandbox"] = false;
  return out;
}

export function decodeWorkspaceRow(v: unknown): WorkspaceRow {
  const o = decode.object(v, "workspaceRow");
  return {
    name: decode.str(o, "name", "workspaceRow"),
    dir: decode.str(o, "dir", "workspaceRow"),
    repos: decode.stringList(o, "repos", "workspaceRow"),
    // 無い項目と null は「要る」(前の版の行は持たない)
    specReview: decode.boolOr(o, "specReview", true, "workspaceRow"),
    // 無い項目と null は「使う」
    sandbox: decode.boolOr(o, "sandbox", true, "workspaceRow"),
  };
}

function toDomain(r: WorkspaceRow): workspace.Workspace {
  const name = workspace.newName(r.name);
  const dir = fspath.newAbs(r.dir);
  const repos = r.repos.map((raw) => repo.newPath(raw));
  return workspace.open(name, dir, repos, r.specReview, r.sandbox);
}

// corrupt は検証に失敗した行のエラーを作る。NotFoundError と取り違えないよう、素の Error に元のエラーを cause で持つ。
export function corrupt(what: string, err: unknown): Error {
  return new Error(`state.json の${what}が壊れています: ${message(err)}`, { cause: err });
}

// WorkspaceRepository は app/workspace の Repository の実装。
export class WorkspaceRepository implements appworkspace.Repository, apptask.WorkspaceFinder {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  list(_signal?: AbortSignal): Promise<workspace.Workspace[]> {
    return this.store.view((st) =>
      st.workspaces.map((row) => {
        try {
          return toDomain(row);
        } catch (e) {
          throw corrupt(`ワークスペース ${row.name}`, e);
        }
      }),
    );
  }

  find(name: workspace.Name, _signal?: AbortSignal): Promise<workspace.Workspace> {
    return this.store.view((st) => {
      const row = st.workspaces.find((r) => r.name === name.toString());
      if (row === undefined) {
        throw new NotFoundError(`workspace ${name.toString()}`);
      }
      try {
        return toDomain(row);
      } catch (e) {
        throw corrupt(`ワークスペース ${row.name}`, e);
      }
    });
  }

  save(w: workspace.Workspace, _signal?: AbortSignal): Promise<void> {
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

  delete(name: workspace.Name, _signal?: AbortSignal): Promise<void> {
    return this.store.update((st) => {
      const i = st.workspaces.findIndex((r) => r.name === name.toString());
      if (i < 0) {
        throw new NotFoundError(`workspace ${name.toString()}`);
      }
      st.workspaces.splice(i, 1);
    });
  }

  imported(_signal?: AbortSignal): Promise<boolean> {
    return this.store.view((st) => st.imported);
  }

  markImported(_signal?: AbortSignal): Promise<void> {
    return this.store.update((st) => {
      st.imported = true;
    });
  }
}
