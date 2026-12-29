// 返事待ちの件数を PC ごとに覚え、合計を Dock に出す。
import type { Badge } from "../../app/attention/watcher";
import { errorText } from "../../domain/errors";

export class Badges {
  private readonly counts = new Map<string, number>();

  constructor(private readonly dock: Badge) {}

  // set は PC 1 台の件数を置き換える。切れた PC は 0 にする。
  async set(machine: string, count: number): Promise<void> {
    if (count === 0) this.counts.delete(machine);
    else this.counts.set(machine, count);
    let total = 0;
    for (const n of this.counts.values()) total += n;
    await this.dock.setCount(total);
  }

  // of は PC 1 台分の Badge。
  of(machine: string): Badge {
    return { setCount: (count) => this.set(machine, count) };
  }

  // report は set を待たずに流す。
  report(machine: string, count: number): void {
    void this.set(machine, count).catch((e: unknown) =>
      console.error("返事待ちの件数を出せません", { err: errorText(e) }),
    );
  }
}
