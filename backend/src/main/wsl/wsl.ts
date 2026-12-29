// WSL のディストリビューションを、つなぐ相手の一覧に足し引きする。
import { plainCodec } from "../../app/remote/wire";
import { ConflictError, errorText, NotFoundError } from "../../domain/errors";
import * as config from "../../infra/config/config";
import { headlessInstalled, prepareHeadless } from "../../infra/wsl/install";
import { Selection } from "../../infra/wsl/selection";
import { listDistros, WslDialer } from "../../infra/wsl/wsl";
import type { Link } from "../core";
import type { Distros, Machines } from "../remote/ports";

// 安全を実機で確かめるまで(docs/design.md)、WSL を使えないようにしておく。
// true にするときは、画面なしの実行ファイルをリリースの配布物に入れる(release.yml の pack-windows.ps1 に -Headless を付ける)。
const wslReady = false;

// 起動の準備を待つ上限(WslDialer の 60 秒)より長くし、Connector が先に諦めないようにする。
const dialLimitMs = 70_000;
// アプリを終えるとき、WSL の中の片づけを待つ上限。手元のエージェントの停止(5 秒)と合わせて、全体の上限(10 秒)に収める。
// 過ぎても、入力が閉じているので中は自分で終わる。
const closeTimeoutMs = 4000;

type Dialing = Pick<WslDialer, "dial" | "ended">;

export type Deps = {
  readonly ready: boolean;
  readonly closeTimeoutMs: number;
  readonly installed: () => boolean;
  readonly names: () => Promise<string[]>;
  readonly selection: () => Pick<Selection, "load" | "save">;
  readonly dialer: (name: string) => Promise<Dialing>;
};

function realDeps(): Deps {
  return {
    ready: wslReady && config.isWindows(),
    closeTimeoutMs,
    installed: headlessInstalled,
    names: () => listDistros(),
    selection: () => new Selection(config.appSupportDir().join("wsl.json").toString()),
    dialer: async (distro) => new WslDialer({ distro, command: await prepareHeadless() }),
  };
}

// openWsl は、設定に出す一覧と、選んであるものを起動のときに足す部品を兼ねたものを返す。使えない版では何もしない。
export function openWsl(machines: Machines, deps: Deps = realDeps()): Distros & Link {
  return new Wsl(machines, deps);
}

class Wsl implements Distros, Link {
  readonly #machines: Machines;
  readonly #d: Deps;
  // 足してあるものを外す関数
  readonly #added = new Map<string, () => void>();
  // 外したあとも、終わるのを待つために残す
  readonly #dialers: Dialing[] = [];
  // 選択の読み書きと足し引きは、呼ばれた順に 1 つずつ流す
  #tail: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(machines: Machines, deps: Deps) {
    this.#machines = machines;
    this.#d = deps;
  }

  // list は、入っているものと、選んだまま無くなったもの(外せるように)を返す。
  async list() {
    if (!this.#d.ready) return [];
    const [names, on] = await Promise.all([this.#d.names(), this.#d.selection().load()]);
    return [...new Set([...names, ...on])].map((name) => ({ name, on: on.includes(name) }));
  }

  set(name: string, on: boolean): Promise<void> {
    return this.#locked(async () => {
      if (!this.#d.ready) throw new ConflictError("WSL は、まだこの版では使えません");
      const selection = this.#d.selection();
      const rest = (await selection.load()).filter((n) => n !== name);
      if (!on) {
        await selection.save(rest);
        this.#added.get(name)?.();
        this.#added.delete(name);
        return;
      }
      if (!this.#d.installed()) throw new ConflictError("このアプリには、WSL の中で動かす tsumugi が入っていません");
      if (!(await this.#d.names()).includes(name)) throw new NotFoundError(`WSL のディストリビューション ${name}`);
      await selection.save([...rest, name]);
      await this.#add(name);
    });
  }

  start(): void {
    if (!this.#d.ready) return;
    void this.#locked(async () => {
      for (const name of await this.#d.selection().load()) {
        try {
          await this.#add(name);
        } catch (e) {
          console.error("WSL につなげません", { distro: name, err: errorText(e) });
        }
      }
    }).catch((e) => console.error("選んだ WSL につなげません", { err: errorText(e) }));
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const remove of this.#added.values()) remove();
    this.#added.clear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.#d.closeTimeoutMs);
    });
    await Promise.race([Promise.all(this.#dialers.map((d) => d.ended())), limit]);
    clearTimeout(timer);
  }

  async #add(name: string): Promise<void> {
    if (this.#added.has(name)) return;
    const dialer = await this.#d.dialer(name);
    // 待つあいだにアプリが終わり始めたら、起動しない
    if (this.#closed) return;
    this.#dialers.push(dialer);
    const remove = this.#machines.add({
      id: `wsl:${name}`,
      kind: "wsl",
      name,
      dialer,
      // 自分で起動した子なので、確かめず、操作も限らない
      authenticate: async () => ({ ok: true, codec: plainCodec }),
      restricted: false,
      dialLimitMs,
    });
    this.#added.set(name, remove);
  }

  #locked<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(fn);
    this.#tail = result.catch(() => {});
    return result;
  }
}
