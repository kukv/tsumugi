// 設定のユースケース。
import { errorText } from "../../domain/errors";
import * as settings from "../../domain/settings/settings";
import type { Dirs } from "./dirs";
import type { Importer } from "./importer";
import type { RemoteRepository, Repository } from "./repository";

// Service が使うもの。
export type Deps = {
  readonly r: Repository;
  readonly remote: RemoteRepository;
  readonly d: Dirs;
  readonly importer: Importer;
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

  // リモート接続がオンかを返す。読めなければ、ログに残してオフにする
  // (投げると settings の要求ごと失敗し、アプリの最初の画面が開かないため)。
  async remoteEnabled(signal?: AbortSignal): Promise<boolean> {
    try {
      return await this.deps.remote.load(signal);
    } catch (e) {
      console.warn("リモート接続の設定を読めないので、オフにします", { err: errorText(e) });
      return false;
    }
  }

  setRemote(on: boolean, signal?: AbortSignal): Promise<void> {
    return this.deps.remote.save(on, signal);
  }

  // ワークスペースの置き場所を作ってから、置き場所だけを変えて保存し、まだなら既存のワークスペースを取り込む。
  // 取り込みに失敗したら、置き場所は保存したまま投げる(次の保存か起動でもう一度取り込む)。
  async saveLocations(l: settings.Locations, signal?: AbortSignal): Promise<void> {
    const st = await this.deps.r.load(signal);
    await this.deps.d.ensureDir(l.workspaceRoot, signal);
    await this.deps.r.save(new settings.Settings({ ...st, locations: l }), signal);
    await this.deps.importer.importOnce(signal);
  }
}
