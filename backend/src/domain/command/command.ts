// 入力欄の「/」の候補になる、スラッシュコマンドとスキル(Go の internal/domain/command に当たる)。

// CLI の端末の画面でしか意味を持たないコマンドの名前。
const screenOnly: ReadonlySet<string> = new Set(["doctor", "color", "focus", "reload-plugins"]);

// CLI が知らせるスラッシュコマンドかスキル。name は先頭の「/」を含まない。
export class Command {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;

  constructor(init: { readonly name: string; readonly description: string; readonly argumentHint: string }) {
    this.name = init.name;
    this.description = init.description;
    this.argumentHint = init.argumentHint;
  }

  // 入力欄から送って使えるコマンドかを返す。
  isUsable(): boolean {
    return !screenOnly.has(this.name);
  }
}

// 使えるコマンドだけを元の順で返す。
export function usable(cmds: readonly Command[]): readonly Command[] {
  return cmds.filter((c) => c.isUsable());
}

// own が 1 件以上なら own を、無ければ fallback を返す。どちらも空なら空の配列を返す。
export function prefer(own: readonly Command[], fallback: readonly Command[]): readonly Command[] {
  if (own.length > 0) return own;
  if (fallback.length > 0) return fallback;
  return [];
}
