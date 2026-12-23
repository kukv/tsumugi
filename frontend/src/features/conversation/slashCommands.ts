import type { CommandView } from "../../api/client";

// 入力欄がコマンド名を打っている途中なら / の後ろ、そうでなければ null
export function slashQuery(text: string): string | null {
  return /^\/(\S*)$/.exec(text)?.[1] ?? null;
}

// query に当たるコマンドを、名前の先頭・: の後ろの先頭・名前の途中・説明の順に並べる。同じ段の中は元の順
export function matchCommands(commands: CommandView[], query: string): CommandView[] {
  const q = query.toLowerCase();
  const rank = (c: CommandView): number => {
    const name = c.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.slice(name.indexOf(":") + 1).startsWith(q)) return 1;
    if (name.includes(q)) return 2;
    if (c.description.toLowerCase().includes(q)) return 3;
    return -1;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((m) => m.command);
}

export function firstLine(description: string): string {
  return description.split("\n")[0];
}
