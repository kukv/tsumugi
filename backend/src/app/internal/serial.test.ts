import { describe, expect, test } from "bun:test";
import { Serial } from "./serial";

// 外から resolve できる Promise(仕事の途中で待たせるため)。
function gate(): { promise: Promise<void>; open: () => void } {
  let open = () => {};
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}

describe("Serial", () => {
  test("並べた 3 つの仕事は、始めた順に 1 つずつ動く", async () => {
    const s = new Serial();
    const log: string[] = [];
    const gates = [gate(), gate(), gate()];
    const work = (i: number) => async () => {
      log.push(`start ${i}`);
      await gates[i]?.promise;
      // 待ちから戻ったあとにも一度譲り、ほかの仕事が割り込めるようにする
      await Promise.resolve();
      log.push(`end ${i}`);
      return i;
    };
    // await せずに並べる
    const results = [s.run(work(0)), s.run(work(1)), s.run(work(2))];

    // 逆の順に開けても、前の仕事が終わるまで次は始まらない
    gates[2]?.open();
    gates[1]?.open();
    await Promise.resolve();
    expect(log).toEqual(["start 0"]);
    gates[0]?.open();

    expect(await Promise.all(results)).toEqual([0, 1, 2]);
    expect(log).toEqual(["start 0", "end 0", "start 1", "end 1", "start 2", "end 2"]);
  });

  test("前の仕事が投げても、次の仕事は動き、投げたものはその呼び出しにだけ返る", async () => {
    const s = new Serial();
    const log: string[] = [];
    const boom = new Error("boom");
    const first = s.run(async () => {
      log.push("first");
      await Promise.resolve();
      throw boom;
    });
    // 同期に投げる仕事も、rejection として返る
    const second = s.run((): Promise<string> => {
      log.push("second");
      throw new Error("sync");
    });
    const third = s.run(async () => {
      log.push("third");
      return "ok";
    });

    await expect(first).rejects.toBe(boom);
    await expect(second).rejects.toThrow("sync");
    expect(await third).toBe("ok");
    expect(log).toEqual(["first", "second", "third"]);
  });

  test("waiting は、積んだがまだ始まっていない仕事の数を返す", async () => {
    const s = new Serial();
    const g = gate();
    const first = s.run(async () => {
      await g.promise;
      return s.waiting;
    });
    const second = s.run(async () => s.waiting);
    await Promise.resolve();
    expect(s.waiting).toBe(1);
    g.open();

    expect(await first).toBe(1);
    expect(await second).toBe(0);
  });
});
