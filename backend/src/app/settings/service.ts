// 設定のユースケース。
import * as settings from "../../domain/settings/settings";
import type { Dirs } from "./dirs";
import type { Importer } from "./importer";
import type { RemoteSwitch } from "./remote";
import type { Repository } from "./repository";

// Service が使うもの。
export type Deps = {
  readonly r: Repository;
  readonly d: Dirs;
  readonly importer: Importer;
  readonly remote: RemoteSwitch;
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

  // ワークスペースの置き場所を作ってから、置き場所だけを変えて保存し、まだなら既存のワークスペースを取り込む。
  // 取り込みに失敗したら、置き場所は保存したまま投げる(次の保存か起動でもう一度取り込む)。
  async saveLocations(l: settings.Locations, signal?: AbortSignal): Promise<void> {
    const st = await this.deps.r.load(signal);
    await this.deps.d.ensureDir(l.workspaceRoot, signal);
    await this.deps.r.save(new settings.Settings({ ...st, locations: l }), signal);
    await this.deps.importer.importOnce(signal);
  }

  // リモート接続がオンか。オンオフの判定はここだけに置く。オフなら、画面に出さず、待ち受けも接続もしない。
  remoteEnabled(signal?: AbortSignal): Promise<boolean> {
    return this.deps.remote.enabled(signal);
  }

  setRemote(on: boolean, signal?: AbortSignal): Promise<void> {
    return this.deps.remote.save(on, signal);
  }
}
