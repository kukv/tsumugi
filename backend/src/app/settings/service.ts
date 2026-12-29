// 設定のユースケース。
import { errorText } from "../../domain/errors";
import * as settings from "../../domain/settings/settings";
import { Serial } from "../internal/serial";
import type { Dirs } from "./dirs";
import type { Importer } from "./importer";
import type { RemoteSwitch } from "./remoteswitch";
import type { RemoteRepository, Repository } from "./repository";

// Service が使うもの。
export type Deps = {
  readonly r: Repository;
  readonly remote: RemoteRepository;
  readonly remoteSwitch: RemoteSwitch;
  readonly d: Dirs;
  readonly importer: Importer;
};

// Service は設定のユースケース。
export class Service {
  private readonly deps: Deps;
  // リモート接続のオンとオフを、呼んだ順に保存する
  private readonly switching = new Serial();
  // setRemote でオフにした回数
  private remoteStops = 0;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // 保存した設定を返す。
  get(signal?: AbortSignal): Promise<settings.Settings> {
    return this.deps.r.load(signal);
  }

  // 保存したオンオフを返す。起動のときに、始めるかを決めるのに使う。
  // 読めなければ、ログに残してオフにする(投げると起動に失敗するため)。
  async remoteEnabled(signal?: AbortSignal): Promise<boolean> {
    try {
      return await this.deps.remote.load(signal);
    } catch (e) {
      console.warn("リモート接続の設定を読めないので、オフにします", { err: errorText(e) });
      return false;
    }
  }

  // リモート接続がいまオンか。保存した値ではなく、動いているかを返す
  // (動かすあいだにファイルが変わることも、オフの保存に失敗することもあるため)。
  remoteOn(): boolean {
    return this.deps.remoteSwitch.isOn();
  }

  // リモート接続を切り替える。オフは保存を待たずに止め、オンは保存してから始める。
  // オンの保存を待つ間にオフにされたら始めない(保存はオフなのに動いている、にしないため)。
  setRemote(on: boolean, signal?: AbortSignal): Promise<void> {
    if (!on) {
      this.remoteStops++;
      this.deps.remoteSwitch.stop();
    }
    const stops = this.remoteStops;
    return this.switching.run(async () => {
      await this.deps.remote.save(on, signal);
      if (on && stops === this.remoteStops) this.deps.remoteSwitch.start();
    });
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
