import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import type { Core } from "../core";
import type { MachineSpec, Machines } from "../remote/ports";
import { type Deps, openWsl } from "./wsl";

let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => logged.mockRestore());

// core は start が使わない
const core = {} as Core;

function setup(over: Partial<Deps> = {}, saved: string[] = []) {
  const state = { saved, calls: [] as string[], specs: [] as MachineSpec[], running: [] as string[] };
  const machines: Machines = {
    add: (m) => {
      state.specs.push(m);
      state.running.push(m.id);
      return () => {
        state.running = state.running.filter((id) => id !== m.id);
      };
    },
  };
  const deps: Deps = {
    ready: true,
    closeTimeoutMs: 50,
    installed: () => true,
    names: async () => {
      state.calls.push("names");
      return ["Ubuntu", "Debian"];
    },
    selection: () => ({
      load: async () => state.saved,
      save: async (names) => {
        await Promise.resolve();
        state.saved = [...names];
      },
    }),
    dialer: async (name) => ({
      dial: () => Promise.reject(new Error(name)),
      ended: async () => {},
    }),
    ...over,
  };
  return { state, wsl: openWsl(machines, deps) };
}

const message = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => (e as Error).message,
  );

describe("使えない版", () => {
  test("一覧は wsl.exe を呼ばずに空、切り替えは断り、起動しても足さない", async () => {
    const { state, wsl } = setup({ ready: false }, ["Ubuntu"]);
    expect(await wsl.list()).toEqual([]);
    for (const on of [true, false]) {
      expect(await message(wsl.set("Ubuntu", on))).toBe("いまの状態ではできません: WSL は、まだこの版では使えません");
    }
    wsl.start(core);
    await wsl.close();
    expect(state).toEqual({ saved: ["Ubuntu"], calls: [], specs: [], running: [] });
  });

  test("安全を実機で確かめるまで、本物は使えない版のまま", async () => {
    const wsl = openWsl({ add: () => () => {} });
    expect(await wsl.list()).toEqual([]);
    expect(await message(wsl.set("Ubuntu", true))).toBe("いまの状態ではできません: WSL は、まだこの版では使えません");
  });
});

describe("使える版", () => {
  test("オンにすると保存して足し、オフにすると外す", async () => {
    const { state, wsl } = setup();
    await wsl.set("Ubuntu", true);
    await wsl.set("Ubuntu", true);
    expect(await wsl.list()).toEqual([
      { name: "Ubuntu", on: true },
      { name: "Debian", on: false },
    ]);
    expect(state.saved).toEqual(["Ubuntu"]);
    expect(state.specs).toHaveLength(1);
    const { id, kind, name, restricted, dialLimitMs, authenticate } = state.specs[0] as MachineSpec;
    expect({ id, kind, name, restricted }).toEqual({
      id: "wsl:Ubuntu",
      kind: "wsl",
      name: "Ubuntu",
      restricted: false,
    });
    expect(dialLimitMs).toBeGreaterThan(60_000);
    expect(await authenticate(undefined as never)).toMatchObject({ ok: true });
    await wsl.set("Ubuntu", false);
    expect(state.saved).toEqual([]);
    expect(state.running).toEqual([]);
  });

  test("同時に切り替えても、選択を取りこぼさない", async () => {
    const { state, wsl } = setup();
    await Promise.all([wsl.set("Ubuntu", true), wsl.set("Debian", true)]);
    expect(state.saved).toEqual(["Ubuntu", "Debian"]);
    expect(state.running).toEqual(["wsl:Ubuntu", "wsl:Debian"]);
  });

  test("選んだまま無くなったものも一覧に出し、オフにできる", async () => {
    const { state, wsl } = setup({}, ["Gone"]);
    expect((await wsl.list()).at(-1)).toEqual({ name: "Gone", on: true });
    await wsl.set("Gone", false);
    expect(state.saved).toEqual([]);
  });

  test("無い名前と、実行ファイルの無いアプリでは、オンにできない", async () => {
    const { state, wsl } = setup();
    expect(await message(wsl.set("Gone", true))).toBe("見つかりません: WSL のディストリビューション Gone");
    expect(await message(setup({ installed: () => false }).wsl.set("Ubuntu", true))).toBe(
      "いまの状態ではできません: このアプリには、WSL の中で動かす tsumugi が入っていません",
    );
    expect(state.saved).toEqual([]);
  });

  test("起動すると、選んであるものを足す。1 つ失敗しても残りを足す", async () => {
    const { state, wsl } = setup(
      {
        dialer: async (name) => {
          if (name === "Ubuntu") throw new Error("作れない");
          return { dial: () => Promise.reject(new Error(name)), ended: async () => {} };
        },
      },
      ["Ubuntu", "Debian"],
    );
    wsl.start(core);
    await wsl.set("Gone", false);
    expect(state.running).toEqual(["wsl:Debian"]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  test("閉じると全部外し、終わるのを待つ。終わらなくても上限で戻る", async () => {
    let end = (): void => {};
    const ended = new Promise<void>((r) => {
      end = r;
    });
    const waiting = { dial: () => Promise.reject(new Error("")), ended: () => ended };
    const { state, wsl } = setup({ closeTimeoutMs: 60_000, dialer: async () => waiting });
    await wsl.set("Ubuntu", true);
    let done = false;
    const closing = wsl.close().then(() => {
      done = true;
    });
    expect(state.running).toEqual([]);
    await Bun.sleep(20);
    expect(done).toBe(false);
    end();
    await closing;
    await wsl.close();

    const stuck = setup({ dialer: async () => ({ ...waiting, ended: () => new Promise(() => {}) }) });
    await stuck.wsl.set("Ubuntu", true);
    await stuck.wsl.close();
  });

  test("足す準備のあいだに閉じたら、起動しない", async () => {
    let ready = (): void => {};
    const prepared = new Promise<void>((r) => {
      ready = r;
    });
    const { state, wsl } = setup(
      {
        dialer: async () => {
          await prepared;
          return { dial: () => Promise.reject(new Error("")), ended: async () => {} };
        },
      },
      ["Ubuntu"],
    );
    wsl.start(core);
    await wsl.close();
    ready();
    await message(wsl.set("Gone", false));
    expect(state.specs).toEqual([]);
  });
});
