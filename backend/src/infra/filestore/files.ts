// 状態の置き場のファイルを書く助け。
// 保存ごとのファイルと store.ts の両方が使うので、読み込みが輪にならないよう分ける。
import { rename, rm, writeFile } from "node:fs/promises";
import { errorText } from "../../domain/errors";

export const dirPerm = 0o750;
export const filePerm = 0o600;

// FileOps は state.json・commands.json・models.json・applied.json・contexts/・remote.json・remote/・launches.json を書くファイルの操作。テストで、一時ファイルを書いたあとの失敗を起こすために差し替える。
export type FileOps = {
  readonly writeFile: (path: string, data: string, mode: number) => Promise<void>;
  readonly rename: (from: string, to: string) => Promise<void>;
};

export const nodeFileOps: FileOps = {
  writeFile: (path, data, mode) => writeFile(path, data, { mode }),
  rename: (from, to) => rename(from, to),
};

// replaceFile は data を path + ".tmp" に書いてから rename で path を置き換える。
// 途中で落ちても path は前の中身のまま残る。rename に失敗したら一時ファイルを消す。
export async function replaceFile(io: FileOps, path: string, data: string, name: string): Promise<void> {
  const tmp = `${path}.tmp`;
  try {
    await io.writeFile(tmp, data, filePerm);
  } catch (e) {
    throw wrap(`${name} を書けません`, e);
  }
  try {
    await io.rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw wrap(`${name} を置き換えられません`, e);
  }
}

export function code(e: unknown): unknown {
  return (e as { code?: unknown } | undefined)?.code;
}

// 素の Error に前置きを付け、元のエラーを cause で持つ。
export function wrap(prefix: string, e: unknown): Error {
  return new Error(`${prefix}: ${errorText(e)}`, { cause: e });
}
