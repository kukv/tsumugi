import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { type BeforeQuitEvent, bindQuit, Shutdown } from "./shutdown";

// TS は Electrobun の before-quit を待てないので、片づけの順・一度だけ・上限と、止めてから改めて終える形を確かめる(Review Focus 3)。

let warned: Mock<typeof console.warn>;
let logged: Mock<typeof console.error>;
beforeEach(() => {
  warned = spyOn(console, "warn").mockImplementation(() => {});
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  warned.mockRestore();
  logged.mockRestore();
});

// steps は呼ばれた順を calls に残す片づけ。stopAll は gate が、settleRemote は remote が決まるまで待つ。
// killAll は上限に当たったときだけ呼ばれる。
function steps(gate: Promise<void> = Promise.resolve(), remote: Promise<void> = Promise.resolve()) {
  const calls: string[] = [];
  return {
    calls,
    steps: {
      stopRemote: () => {
        calls.push("stopRemote");
      },
      stopAll: async () => {
        calls.push("stopAll:start");
        await gate;
        calls.push("stopAll:end");
      },
      settleRemote: async () => {
        calls.push("settleRemote");
        await remote;
      },
      closeWatcher: async () => {
        calls.push("closeWatcher");
      },
      disconnect: () => {
        calls.push("disconnect");
      },
      killAll: () => {
        calls.push("killAll");
      },
    },
  };
}

describe("Shutdown", () => {
  test("リモート接続を止め、stopAll、リモート接続の後始末、見張りの順に終え、最後に送り先を外す", async () => {
    const { calls, steps: s } = steps();
    await new Shutdown(s).run();
    expect(calls).toEqual(["stopRemote", "stopAll:start", "stopAll:end", "settleRemote", "closeWatcher", "disconnect"]);
  });

  test("リモート接続の後始末が遅くても stopAll は待たずに流れ、後始末が終わってから見張りを閉じる", async () => {
    const remote = Promise.withResolvers<void>();
    const { calls, steps: s } = steps(undefined, remote.promise);
    const waiting = Promise.withResolvers<void>();
    const running = new Shutdown({
      ...s,
      settleRemote: () => {
        const settling = s.settleRemote();
        waiting.resolve();
        return settling;
      },
    }).run();
    await waiting.promise;
    expect(calls).toEqual(["stopRemote", "stopAll:start", "stopAll:end", "settleRemote"]);
    remote.resolve();
    await running;
    expect(calls.slice(4)).toEqual(["closeWatcher", "disconnect"]);
  });

  test("リモート接続の後始末が投げても、残りを流す", async () => {
    const { calls, steps: s } = steps();
    await new Shutdown({
      ...s,
      settleRemote: async () => {
        throw new Error("終わらせられない");
      },
    }).run();
    expect(calls).toEqual(["stopRemote", "stopAll:start", "stopAll:end", "closeWatcher", "disconnect"]);
    expect(logged).toHaveBeenCalledWith("リモート接続の後始末ができません", { err: "終わらせられない" });
  });

  test("リモート接続の後始末が終わらなくても、上限で終わる", async () => {
    const { calls, steps: s } = steps(undefined, new Promise<void>(() => {}));
    await new Shutdown(s, 50).run();
    expect(calls).toEqual(["stopRemote", "stopAll:start", "stopAll:end", "settleRemote", "killAll"]);
  });

  test("終わりを 2 回求めても、片づけは 1 回だけ走る", async () => {
    const { calls, steps: s } = steps();
    const sd = new Shutdown(s);
    expect(sd.started).toBe(false);
    const first = sd.run();
    expect(sd.started).toBe(true);
    const second = sd.run();
    expect(second).toBe(first);
    await Promise.all([first, second]);
    await sd.run();
    expect(calls.filter((c) => c === "stopAll:start")).toHaveLength(1);
    expect(calls.filter((c) => c === "disconnect")).toHaveLength(1);
  });

  test("stopAll が解決しないときも、上限で終わる", async () => {
    const { calls, steps: s } = steps(new Promise<void>(() => {}));
    const started = performance.now();
    await new Shutdown(s, 50).run();
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(calls).toEqual(["stopRemote", "stopAll:start", "killAll"]);
    expect(warned).toHaveBeenCalledWith("片づけが上限の時間までに終わらないまま終了します", { timeoutMs: 50 });
  });

  test("killAll が投げても、run は reject しない", async () => {
    const { steps: s } = steps(new Promise<void>(() => {}));
    const sd = new Shutdown(
      {
        ...s,
        killAll: () => {
          throw new Error("止められない");
        },
      },
      20,
    );
    await sd.run();
    expect(logged).toHaveBeenCalledWith("残ったエージェントを止められません", { err: "止められない" });
  });

  test("片づけの 1 つが投げても、残りを流し、run は reject しない", async () => {
    const calls: string[] = [];
    const sd = new Shutdown({
      stopRemote: () => {
        calls.push("stopRemote");
        throw new Error("切れない");
      },
      stopAll: async () => {
        calls.push("stopAll");
        throw new Error("止められない");
      },
      settleRemote: async () => {
        calls.push("settleRemote");
      },
      closeWatcher: async () => {
        calls.push("closeWatcher");
        throw "文字列";
      },
      disconnect: () => {
        calls.push("disconnect");
      },
      killAll: () => {
        calls.push("killAll");
      },
    });
    await sd.run();
    expect(calls).toEqual(["stopRemote", "stopAll", "settleRemote", "closeWatcher", "disconnect"]);
    expect(logged).toHaveBeenCalledTimes(3);
    expect(logged).toHaveBeenCalledWith("リモート接続を止められません", { err: "切れない" });
  });
});

// FakeEvents は Electrobun の events の偽物。emit は before-quit を同期で流し、止められたかを返す(Electrobun の requestQuitApproval と同じ)。
class FakeEvents {
  private readonly handlers: ((e: BeforeQuitEvent) => void)[] = [];

  on(name: "before-quit", handler: (e: BeforeQuitEvent) => void): void {
    expect(name).toBe("before-quit");
    this.handlers.push(handler);
  }

  // emit は終わってよいなら true を返す。
  emit(): boolean {
    const e: BeforeQuitEvent = { response: undefined };
    for (const h of this.handlers) h(e);
    return e.response?.allow !== false;
  }
}

describe("bindQuit", () => {
  test("1 回目は止めて片づけ、終わったら改めて終える。2 回目は止めない", async () => {
    const { calls, steps: s } = steps();
    const sd = new Shutdown(s);
    const events = new FakeEvents();
    const quitted = Promise.withResolvers<void>();
    let quits = 0;
    const quit = (): void => {
      quits++;
      // 本物の quit と同じく、もう一度 before-quit を流し、止められなければ終える
      if (events.emit()) quitted.resolve();
    };
    bindQuit(events, quit, sd);

    // 利用者の終わりの操作(Cmd+Q など)
    expect(events.emit()).toBe(false);
    expect(sd.started).toBe(true);
    await quitted.promise;
    expect(quits).toBe(1);
    expect(calls).toEqual(["stopRemote", "stopAll:start", "stopAll:end", "settleRemote", "closeWatcher", "disconnect"]);
  });

  test("片づけの途中にもう一度終わりを求めても止め、片づけも quit も 1 回だけ", async () => {
    const gate = Promise.withResolvers<void>();
    const { calls, steps: s } = steps(gate.promise);
    const sd = new Shutdown(s);
    const events = new FakeEvents();
    const quitted = Promise.withResolvers<void>();
    let quits = 0;
    bindQuit(
      events,
      () => {
        quits++;
        if (events.emit()) quitted.resolve();
      },
      sd,
    );

    expect(events.emit()).toBe(false);
    // 片づけの途中の 2 回目
    expect(events.emit()).toBe(false);
    gate.resolve();
    await quitted.promise;
    expect(quits).toBe(1);
    expect(calls.filter((c) => c === "stopAll:start")).toHaveLength(1);
  });

  test("quit が投げても、受け手は投げずにログに残す", async () => {
    const { steps: s } = steps();
    const sd = new Shutdown(s);
    const events = new FakeEvents();
    const failed = Promise.withResolvers<void>();
    logged.mockImplementation(() => failed.resolve());
    bindQuit(
      events,
      () => {
        throw new Error("終われない");
      },
      sd,
    );
    expect(events.emit()).toBe(false);
    await failed.promise;
    expect(logged).toHaveBeenCalledWith("アプリを終えられません", { err: "終われない" });
  });
});
