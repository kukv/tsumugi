import { beforeEach, describe, expect, test } from "bun:test";
import { ConflictError } from "../../domain/errors";
import { settle } from "../apptest/settle";
import { Access, type AccessDeps } from "./access";
import type { AccessState } from "./deps";
import { captureLogs, FakeClock, outcome } from "./helpers.test";

const logs = captureLogs();

// 呼ばれた順を記録する偽物。fail に入れた名前の仕事は投げる。
class Fake {
  readonly clock = new FakeClock();
  calls: string[] = [];
  readonly fail = new Set<string>();
  // 入れておくと、公開はこれを待つ
  hold: Promise<void> | undefined;
  saved: AccessState = { on: false, exposed: false };
  // 同じポートに別の公開設定が足されている
  mixed = false;

  step(name: string): void {
    this.calls.push(name);
    if (this.fail.has(name)) throw new ConflictError(`${name} の失敗`);
  }

  access(over: Partial<AccessDeps> = {}): Access {
    return new Access(
      {
        released: true,
        clock: this.clock,
        repo: {
          load: async () => this.saved,
          save: async (s) => {
            this.step(`save on=${s.on} exposed=${s.exposed}`);
            this.saved = s;
          },
        },
        listen: async () => {
          this.step("listen");
          return { close: async () => this.step("close") };
        },
        expose: async (mark, signal) => {
          this.step("check");
          await mark();
          this.step("expose");
          await this.hold;
          signal.throwIfAborted();
        },
        unexpose: async () => {
          this.step("unexpose");
          return !this.mixed;
        },
        setAccepting: (on) => this.step(`accept ${on}`),
        explain: async (e) => (e as Error).message,
        ...over,
      },
      this.saved,
    );
  }

  take(): string[] {
    return this.calls.splice(0);
  }
}

let f: Fake;
beforeEach(() => {
  f = new Fake();
});

const turnedOn = [
  "listen",
  "check",
  "save on=false exposed=true",
  "expose",
  "save on=true exposed=true",
  "accept true",
];
const undone = ["unexpose", "save on=false exposed=false", "close"];

describe("オンとオフ", () => {
  test("オンは、公開できてから保存し、最後に受け始める", async () => {
    const a = f.access();
    await a.setOn(true);
    expect(f.take()).toEqual(turnedOn);
    expect(a.status()).toEqual({ on: true, problem: "" });
    await a.setOn(true);
    expect(f.take()).toEqual([]);
  });

  test("オフは、先に切ってから片づける", async () => {
    const a = f.access();
    await a.setOn(true);
    f.take();
    await a.setOn(false);
    expect(f.take()).toEqual([
      "accept false",
      "accept false",
      "save on=false exposed=true",
      "unexpose",
      "save on=false exposed=false",
      "close",
    ]);
    expect(a.status()).toEqual({ on: false, problem: "" });
  });

  test.each([
    ["listen", []],
    // 公開を足す前に断られたら(Tailscale が無いなど)、消すものも無い
    ["check", ["close"]],
    ["save on=false exposed=true", ["close"]],
    ["expose", undone],
    ["save on=true exposed=true", undone],
  ])("%s に失敗したら、元に戻してオフのまま投げる", async (step, after) => {
    f.fail.add(step);
    const a = f.access();
    expect(await outcome(a.setOn(true))).toBeInstanceOf(ConflictError);
    expect(f.take()).toEqual([...turnedOn.slice(0, turnedOn.indexOf(step) + 1), ...after]);
    expect(a.status()).toEqual({ on: false, problem: "" });
    expect(f.saved).toEqual({ on: false, exposed: false });
    // 直れば、またオンにできる
    f.fail.clear();
    await a.setOn(true);
    expect(f.calls.at(-1)).toBe("accept true");
  });

  test("オフを保存できなければ、オンのまま受け続けて投げる", async () => {
    const a = f.access();
    await a.setOn(true);
    f.fail.add("save on=false exposed=true");
    expect(await outcome(a.setOn(false))).toBeInstanceOf(ConflictError);
    expect(a.status().on).toBe(true);
    expect(f.calls.at(-1)).toBe("accept true");
  });

  test("公開を消せなくてもオフにし、理由を出して、消えるまで試し直す", async () => {
    const a = f.access();
    await a.setOn(true);
    f.fail.add("unexpose");
    await a.setOn(false);
    expect(a.status()).toEqual({ on: false, problem: "公開を消せていません。自動でもう一度試します" });
    f.take();
    await f.clock.advance(3000);
    // 1、2 秒と延びる
    expect(f.take()).toEqual(["unexpose", "unexpose"]);
    f.fail.clear();
    await f.clock.advance(4000);
    expect(f.take()).toEqual(["unexpose", "save on=false exposed=false"]);
    expect(a.status()).toEqual({ on: false, problem: "" });
    await f.clock.advance(120_000);
    expect(f.calls).toEqual([]);
  });

  test("別の公開設定と混ざっていて消せなければ、消したことにせず、理由を出す", async () => {
    const a = f.access();
    await a.setOn(true);
    f.mixed = true;
    await a.setOn(false);
    expect(f.saved).toEqual({ on: false, exposed: true });
    expect(a.status().problem).toBe(
      "同じポートに別の公開設定があるため、公開を消せていません。Tailscale の設定を確かめてください",
    );
    f.mixed = false;
    await f.clock.advance(1000);
    expect(a.status().problem).toBe("");
    expect(f.saved).toEqual({ on: false, exposed: false });
  });

  test("オンにするのに失敗し、公開も消せなければ、投げたうえで試し直す。オンにし直せば止める", async () => {
    f.fail.add("expose").add("unexpose");
    const a = f.access();
    expect(await outcome(a.setOn(true))).toBeInstanceOf(ConflictError);
    expect(a.status().problem).toContain("公開を消せていません");
    f.fail.clear();
    await a.setOn(true);
    expect(a.status()).toEqual({ on: true, problem: "" });
    f.take();
    await f.clock.advance(120_000);
    expect(f.calls).toEqual([]);
  });

  test("公開を消せないまま終えたら、次の起動で消す", async () => {
    const a = f.access();
    await a.setOn(true);
    f.fail.add("unexpose");
    await a.setOn(false);
    await a.close();
    f.take();
    // 終えたあとは試し直さない
    await f.clock.advance(120_000);
    expect(f.take()).toEqual([]);
    expect(f.saved).toEqual({ on: false, exposed: true });

    f.fail.clear();
    await f.access().start();
    expect(f.take()).toEqual(["unexpose", "save on=false exposed=false"]);
  });

  test("公開を待つあいだにオフにしたら、受け始めずに片づける", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    f.hold = promise;
    const a = f.access();
    const failed = a.setOn(true).catch((e: unknown) => e);
    await settle();
    const off = a.setOn(false);
    resolve();
    expect(await failed).toBeInstanceOf(ConflictError);
    await off;
    expect(f.calls).not.toContain("accept true");
    expect(f.saved).toEqual({ on: false, exposed: false });
  });
});

describe("起動と終わり", () => {
  test("オフで印も無ければ、何もしない", async () => {
    const a = f.access();
    await a.start();
    expect(f.calls).toEqual([]);
  });

  test("オンなら受け始め、前の公開が残っていても使い直す", async () => {
    f.saved = { on: true, exposed: true };
    await f.access().start();
    expect(f.take()).toEqual(["listen", "check", "expose", "accept true"]);
  });

  test("公開できなければ、オンのまま理由を出し、間隔を空けて試し直す", async () => {
    f.saved = { on: true, exposed: false };
    f.fail.add("expose");
    const a = f.access();
    await a.start();
    expect(a.status()).toEqual({ on: true, problem: "いまの状態ではできません: expose の失敗" });
    expect(f.saved).toEqual({ on: true, exposed: false });
    await f.clock.advance(60_000);
    // 1、2、4、8、16、30 秒と延びる。同じ理由は 1 回だけログに書く
    expect(f.calls.filter((c) => c === "expose")).toHaveLength(6);
    expect(logs().match(/受けられません/g)).toHaveLength(1);
    f.fail.clear();
    await f.clock.advance(30_000);
    expect(a.status()).toEqual({ on: true, problem: "" });
    expect(f.calls.at(-1)).toBe("accept true");
  });

  test("試し直しを待つあいだにオフにしたら、もう試さない", async () => {
    f.saved = { on: true, exposed: false };
    f.fail.add("expose");
    const a = f.access();
    await a.start();
    await a.setOn(false);
    f.take();
    await f.clock.advance(120_000);
    expect(f.calls).toEqual([]);
    expect(a.status()).toEqual({ on: false, problem: "" });
  });

  test("終えるときは、切って公開を消し、オンの設定は残す", async () => {
    const a = f.access();
    await a.setOn(true);
    f.take();
    await a.close();
    expect(f.take()).toEqual(["accept false", "unexpose", "save on=true exposed=false", "close"]);
    // 終わり始めたあとは、受け始めない
    await a.start();
    expect(f.take()).toEqual([]);
  });

  test("使えない版では、オンを断り、保存がオンでも受けない。残った公開は消す", async () => {
    f.saved = { on: true, exposed: true };
    const a = f.access({ released: false });
    await a.start();
    expect(f.take()).toEqual(["unexpose", "save on=true exposed=false"]);
    expect(a.status()).toEqual({ on: false, problem: "" });
    const e = await outcome(a.setOn(true));
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toContain("この版では、まだ受け付けをオンにできません");
    expect(f.take()).toEqual([]);
  });
});
