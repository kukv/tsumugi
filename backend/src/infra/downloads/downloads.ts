// 利用者の「ダウンロード」フォルダに、画面で作ったファイルを置く。
import { writeFile } from "node:fs/promises";
import { ConflictError, errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";

// saveSvg は dir に diagram.svg を置き、付けた名前を返す。同じ名前があれば上書きせず、diagram-2.svg のように番号を付ける。
// フォルダへのアクセスを OS に断られたときなど、利用者が手を打てるので ConflictError で包む。
export async function saveSvg(dir: fspath.Abs, text: string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = n === 1 ? "diagram.svg" : `diagram-${n}.svg`;
    try {
      await writeFile(dir.join(name).toString(), text, { flag: "wx" });
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      console.error("SVG を保存できません", { dir: dir.toString(), err: errorText(e) });
      throw new ConflictError("ダウンロードフォルダに保存できません", { cause: e });
    }
  }
}
