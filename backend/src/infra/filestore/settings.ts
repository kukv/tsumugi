// 設定の保存(Go の internal/infra/filestore/settings.go に当たる)。
import type * as appsettings from "../../app/settings/repository";
import type * as appworkspace from "../../app/workspace/service";
import * as fspath from "../../domain/fspath/fspath";
import * as settings from "../../domain/settings/settings";
import * as decode from "./decode";
import type { Store } from "./store";
import { corrupt } from "./workspace";

export type SettingsRow = {
  repoRoots: string[];
  workspaceRoot: string;
};

export function decodeSettingsRow(v: unknown): SettingsRow {
  const o = decode.object(v, "settingsRow");
  return {
    repoRoots: decode.stringList(o, "repoRoots", "settingsRow"),
    workspaceRoot: decode.str(o, "workspaceRoot", "settingsRow"),
  };
}

export function encodeSettingsRow(r: SettingsRow): Record<string, unknown> {
  return { repoRoots: r.repoRoots, workspaceRoot: r.workspaceRoot };
}

// locations はどちらかの置き場所が空なら、未設定(zeroLocations)を返す。
function locations(row: SettingsRow): settings.Locations {
  if (row.repoRoots.length === 0 || row.workspaceRoot === "") {
    return settings.zeroLocations;
  }
  const roots = row.repoRoots.map((raw) => fspath.newAbs(raw));
  const workspaceRoot = fspath.newAbs(row.workspaceRoot);
  return settings.newLocations(roots, workspaceRoot);
}

// SettingsRepository は app/settings の Repository の実装。
export class SettingsRepository implements appsettings.Repository, appworkspace.SettingsReader {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  // load は保存した設定を返す。置き場所が空なら未設定にする。
  load(_signal?: AbortSignal): Promise<settings.Settings> {
    return this.store.view((st) => {
      try {
        return new settings.Settings({ locations: locations(st.settings) });
      } catch (e) {
        throw corrupt("設定", e);
      }
    });
  }

  save(s: settings.Settings, _signal?: AbortSignal): Promise<void> {
    const row: SettingsRow = {
      repoRoots: s.locations.repoRoots.map((r) => r.toString()),
      workspaceRoot: s.locations.workspaceRoot.toString(),
    };
    return this.store.update((st) => {
      st.settings = row;
    });
  }
}
