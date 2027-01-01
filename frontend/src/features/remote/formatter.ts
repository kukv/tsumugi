import type { ReactNode } from "react";

// ふつうの文が収まる時間。計測では 1 字あたり 0.002 ms ほど
const allowanceMs = (source: string) => 1 + source.length * 0.005;
// 超えた分の合計の上限
const maxExcessMs = 2_000;

// 整えた中身。undefined なら、書いたまま出す
type Formatted = ReactNode | undefined;

// 相手の会話の文を整える。1 つの会話を開いている間、同じ文は整え直さず、一度決めた出し方も変えない。
// 整えるのにふつうより余分にかかった時間の合計が上限を超えたら、残りの文は書いたまま出す(画面が固まり続けないように)
export class Formatter {
  private readonly done = new Map<string, Formatted>();
  private excess = 0;

  constructor(private readonly draw: (source: string) => ReactNode) {}

  format(source: string): Formatted {
    if (!this.done.has(source)) this.done.set(source, this.excess > maxExcessMs ? undefined : this.measure(source));
    return this.done.get(source);
  }

  // 会話から無くなった文を忘れる
  keep(sources: ReadonlySet<string>): void {
    for (const source of this.done.keys()) if (!sources.has(source)) this.done.delete(source);
  }

  private measure(source: string): Formatted {
    const start = performance.now();
    try {
      return this.draw(source);
    } catch {
      // 入れ子が深すぎるなどで整えられない文
      return undefined;
    } finally {
      this.excess += Math.max(0, performance.now() - start - allowanceMs(source));
    }
  }
}
