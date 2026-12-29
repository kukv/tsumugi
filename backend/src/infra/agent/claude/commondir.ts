// Linux で、エージェントに本体の .git の commondir を作らせないための支度。
// commondir は git に別の置き場(hooks や設定)を読ませられるが、本体にはふだん無い。無いまま書き込みを塞ぐと、
// Claude Code が空の身代わりを置き、そのあいだ本体の git が全部失敗する。そこで、自分自身を指す . を先に置く。
// 指す先は変わらないが、git rev-parse --git-common-dir は、本体でも相対でなく絶対パスを返すようになる。
import { link, lstat, readFile, rm, writeFile } from "node:fs/promises";
import { ConflictError, errorText } from "../../../domain/errors";
import type * as fspath from "../../../domain/fspath/fspath";
import { trimSpace } from "../../../domain/strings";

const self = ".\n";
// 同時に始まったほかの起動が置き終わるのを待つ回数と間(ミリ秒)。
const attempts = 5;
const interval = 50;

// plantCommondirs は commonDirs のそれぞれに、中身が . の commondir を置き、書き込みを塞ぐべきそのパスを返す。
// もうあって . でないもの(リンクや、ほかの名前からも書けるハードリンクも)には触らず、ConflictError で起動を断る。
// 仕込まれたものかもしれず、利用者のものかもしれないため。
export async function plantCommondirs(commonDirs: readonly fspath.Abs[], signal?: AbortSignal): Promise<string[]> {
  const files = commonDirs.map((dir) => dir.join("commondir").toString());
  for (const file of files) {
    if (signal?.aborted) throw signal.reason;
    try {
      await plant(file);
    } catch (e) {
      if (e instanceof ConflictError) throw e;
      console.error("commondir を置けません", { file, err: errorText(e) });
      throw new ConflictError("リポジトリの .git に書き込めないため、エージェントを起動できません。", { cause: e });
    }
  }
  return files;
}

async function plant(file: string): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    const found = await look(file);
    if (found === "self") return;
    // 途中の中身を本体の git に見せないよう、書き終えたものを link で置く(もうあれば失敗する)
    if (found === "none" && (await put(file))) continue;
    await Bun.sleep(interval);
  }
  throw new ConflictError(
    `リポジトリの .git に見慣れない commondir があるため、エージェントを起動できません。確認してください: ${file}`,
  );
}

async function look(file: string): Promise<"none" | "self" | "other"> {
  try {
    const st = await lstat(file);
    // 大きなファイルを読まないよう、長さも見る
    if (!st.isFile() || st.nlink !== 1 || st.size > self.length) return "other";
    return trimSpace(await readFile(file, "utf8")) === "." ? "self" : "other";
  } catch (e) {
    if (code(e) === "ENOENT") return "none";
    throw e;
  }
}

// put は file を置いて true を返す。先に置かれていたら false。
async function put(file: string): Promise<boolean> {
  const tmp = `${file}.tsumugi-${crypto.randomUUID()}`;
  try {
    await writeFile(tmp, self, { flag: "wx", mode: 0o644 });
    await link(tmp, file);
    return true;
  } catch (e) {
    if (code(e) === "EEXIST") return false;
    if (code(e) !== "EPERM" && code(e) !== "ENOTSUP" && code(e) !== "EOPNOTSUPP") throw e;
  } finally {
    await rm(tmp, { force: true });
  }
  // ハードリンクの無い fs(FAT など)では、じかに書く
  try {
    await writeFile(file, self, { flag: "wx", mode: 0o644 });
    return true;
  } catch (e) {
    if (code(e) === "EEXIST") return false;
    throw e;
  }
}

function code(e: unknown): unknown {
  return (e as { code?: unknown }).code;
}
