// 設定のユースケース(Go の internal/app/settings/service.go に当たる)。
import * as settings from "../../domain/settings/settings";
import type { Dirs } from "./dirs";
import type { Repository } from "./repository";

// Service が使うもの(Go の NewService の引数。名前は Go の Service のフィールド)。
export type Deps = {
  readonly r: Repository;
  readonly d: Dirs;
};

// Service は設定のユースケース。
export class Service {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // 保存した設定を返す。
  get(signal?: AbortSignal): Promise<settings.Settings> {
    return this.deps.r.load(signal);
  }

  // ワークスペースの置き場所を作ってから、置き場所だけを変えて保存する。
  async saveLocations(l: settings.Locations, signal?: AbortSignal): Promise<void> {
    const st = await this.deps.r.load(signal);
    await this.deps.d.ensureDir(l.workspaceRoot, signal);
    await this.deps.r.save(new settings.Settings({ ...st, locations: l }), signal);
  }
}
