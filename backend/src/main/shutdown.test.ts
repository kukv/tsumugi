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

// steps は呼ばれた順を calls に残す片づけ。stopAll は gate が決まるまで待つ。killAll は上限に当たったときだけ呼ばれる。
function steps(gate: Promise<void> = Promise.resolve()) {
  const calls: string[] = [];
  return {
    calls,
    steps: {
      stopAccepting: async () => {},
      stopAll: async () => {
        calls.push("stopAll:start");
        await gate;
        calls.push("stopAll:end");
      },
      closeConnections: async () => {
        calls.push("closeConnections");
      },
      killAll: () => {
        calls.push("killAll");
      },
    },
  };
}

describe("Shutdown", () => {
  test("stopAll が終わってから接続を閉じる", async () => {
    const { calls, steps: s } = steps();
    await new Shutdown(s).run();
    expect(calls).toEqual(["stopAll:start", "stopAll:end", "closeConnections"]);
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
    expect(calls.filter((c) => c === "closeConnections")).toHaveLength(1);
  });

  test("stopAll が解決しないときも、上限で終わる", async () => {
    const { calls, steps: s } = steps(new Promise<void>(() => {}));
    const started = performance.now();
    await new Shutdown(s, 50).run();
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(calls).toEqual(["stopAll:start", "killAll"]);
    expect(warned).toHaveBeenCalledWith("片づけが上限の時間までに終わらないまま終了します", { timeoutMs: 50 });
  });

  test("外からの接続は、stopAll を待たずに止め、終わるまで待つ", async () => {
    const { calls, steps: s } = steps();
    const gate = Promise.withResolvers<void>();
    const stopAccepting = async () => {
      calls.push("stopAccepting:start");
      await gate.promise;
      calls.push("stopAccepting:end");
    };
    const run = new Shutdown({ ...s, stopAccepting }).run();
    await new Promise((r) => setImmediate(r));
    expect(calls).toEqual(["stopAccepting:start", "stopAll:start", "stopAll:end", "closeConnections"]);
    gate.resolve();
    await run;
    expect(calls.at(-1)).toBe("stopAccepting:end");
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
      stopAccepting: async () => {
        throw new Error("止められない");
      },
      stopAll: async () => {
        calls.push("stopAll");
        throw new Error("止められない");
      },
      closeConnections: async () => {
        calls.push("closeConnections");
        throw "文字列";
      },
      killAll: () => {
        calls.push("killAll");
      },
    });
    await sd.run();
    expect(calls).toEqual(["stopAll", "closeConnections"]);
    expect(logged).toHaveBeenCalledTimes(3);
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
    expect(calls).toEqual(["stopAll:start", "stopAll:end", "closeConnections"]);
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
