// 設定のユースケース。
import { errorText } from "../../domain/errors";
import * as settings from "../../domain/settings/settings";
import { Serial } from "../internal/serial";
import type { AIChecker, AIStopper } from "./aistopper";
import type { Dirs } from "./dirs";
import type { Importer } from "./importer";
import type { RemoteSwitch } from "./remoteswitch";
import type { ModelLister, RemoteRepository, Repository } from "./repository";

// Service が使うもの。
export type Deps = {
  readonly r: Repository;
  readonly remote: RemoteRepository;
  readonly remoteSwitch: RemoteSwitch;
  readonly d: Dirs;
  readonly importer: Importer;
  readonly models: ModelLister;
  readonly checker: AIChecker;
  readonly stopper: AIStopper;
  // 閉じたエージェントのうち、残す数からはみ出したものを裏で消す。投げない。実装は task.Service。
  readonly sweepClosed: () => Promise<void>;
};

// Service は設定のユースケース。
export class Service {
  private readonly deps: Deps;
  // 設定を読んでから書くまでを並べる(置き場所と AI の設定が、互いを古い値で上書きしないように)
  private readonly saving = new Serial();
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
    await this.deps.d.ensureDir(l.workspaceRoot, signal);
    await this.saving.run(async () => {
      const st = await this.deps.r.load(signal);
      await this.deps.r.save(new settings.Settings({ ...st, locations: l }), signal);
    });
    await this.deps.importer.importOnce(signal);
  }

  // 閉じたエージェントをタスクごとに残す数だけを変えて保存し、はみ出したものを裏で消す。
  async saveKeepClosed(n: number, signal?: AbortSignal): Promise<void> {
    await this.saving.run(async () => {
      const st = await this.deps.r.load(signal);
      await this.deps.r.save(new settings.Settings({ ...st, keepClosed: n }), signal);
    });
    void this.deps.sweepClosed();
  }

  // AI の設定だけを変えて保存し、オフにした AI の動いている会話を止める(止まることは画面が確かめる)。
  // 新しくオンにした AI は、使えるかを確かめてから保存する。使えなければ、何も保存せずに ConflictError。
  // もうオンの AI は確かめない(使えなくなっていても、ほかの設定を変えられるように)。
  // モデルが対応しないエフォートは既定に戻す。
  // 止めるのに失敗したら、保存したまま投げる。
  saveAI(ai: settings.AISettings, signal?: AbortSignal): Promise<void> {
    return this.saving.run(async () => {
      const st = await this.deps.r.load(signal);
      const { models, checker, stopper } = this.deps;
      await Promise.all(st.ai.turnedOn(ai).map((x) => checker.check(x, signal)));
      const fitted = ai.fit({
        claude: await models.last("claude", signal),
        openai: await models.last("openai", signal),
      });
      await this.deps.r.save(new settings.Settings({ ...st, ai: fitted }), signal);
      await Promise.all(st.ai.turnedOff(fitted).map((x) => stopper.stopAI(x)));
    });
  }
}
