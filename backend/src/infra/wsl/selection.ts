// 使うと選んだディストリビューションの名前を、JSON のファイル 1 つに残す。
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { errorText } from "../../domain/errors";

export class Selection {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  // load は選んだ名前を返す。まだ無ければ空。壊れているか読めなければ、ログに残して空にする(選び直せば済むので、起動も設定の画面も止めない)。
  async load(): Promise<string[]> {
    try {
      const saved = JSON.parse(await readFile(this.#file, "utf8")) as { distros?: unknown } | null;
      const names = saved?.distros;
      if (!Array.isArray(names) || !names.every((n) => typeof n === "string")) throw new Error("distros がありません");
      return names;
    } catch (e) {
      if ((e as { code?: unknown }).code !== "ENOENT") {
        console.warn("選んだ WSL のディストリビューションを読めません", { err: errorText(e) });
      }
      return [];
    }
  }

  // save は一時ファイルに書いてから置き換える。
  async save(names: readonly string[]): Promise<void> {
    const tmp = `${this.#file}.tmp`;
    try {
      await mkdir(path.dirname(this.#file), { recursive: true });
      await writeFile(tmp, JSON.stringify({ version: 1, distros: names }, null, 2), { mode: 0o600 });
      await rename(tmp, this.#file);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw new Error(`WSL の選択を保存できません: ${errorText(e)}`, { cause: e });
    }
  }
}
