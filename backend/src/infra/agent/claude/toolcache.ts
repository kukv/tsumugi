// サンドボックスの中の Bash に使わせる、道具(npm など)の専用のキャッシュ。利用者のキャッシュは書かせない。
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ConflictError, errorText } from "../../../domain/errors";
import { appSupportDir, toolCacheDir } from "../../config/config";

// ToolCache は専用のキャッシュの置き場(dir)と、そこへ向ける環境変数を書いたファイル(envFile)。
// envFile は Bash のたびに流れるので、エージェントが書けない所に置く。
export type ToolCache = { readonly dir: string; readonly envFile: string };

// claude が Bash のコマンドの前に、同じシェルで流すファイルを渡す環境変数。
export const envFileVar = "CLAUDE_ENV_FILE";

// Claude Code が、サンドボックスの中のコマンドにだけ 1 を入れる環境変数。
export const sandboxedVar = "SANDBOX_RUNTIME";

export function defaultToolCache(): ToolCache {
  return { dir: toolCacheDir().toString(), envFile: appSupportDir().join("agent-env.sh").toString() };
}

// 道具ごとの、キャッシュの置き場を変える環境変数。
// yarn 1 系の YARN_CACHE_FOLDER は、2 以降がリポの中に置くキャッシュまで動かすので使わない(1 系は、書けなければ一時ディレクトリを使う)。
// pnpm の 10 までは pnpm_config_ で始まる名前を読まないので、PNPM_HOME でも向ける(npm_config_ で始まる名前は、npm が知らない設定だと警告する)。
function vars(dir: string): [string, string][] {
  return [
    ["npm_config_cache", path.join(dir, "npm")],
    ["BUN_INSTALL_CACHE_DIR", path.join(dir, "bun")],
    ["PNPM_HOME", path.join(dir, "pnpm")],
    ["pnpm_config_store_dir", path.join(dir, "pnpm", "store")],
    ["pnpm_config_cache_dir", path.join(dir, "pnpm", "cache")],
    ["YARN_GLOBAL_FOLDER", path.join(dir, "yarn")],
    ["MISE_CACHE_DIR", path.join(dir, "mise")],
  ];
}

// envScript は envFile の中身。userFile は利用者が自分で指定していたファイルで、あれば先に流す。
// envFile のパスは、サンドボックスの外で動くもの(フック、MCP サーバー、利用者が外に出したコマンド)にも渡る。
// 外では専用のキャッシュを使わせないよう、サンドボックスの中(sandboxedVar が 1)でだけ向ける。
export function envScript(dir: string, userFile: string): string {
  const user = userFile === "" ? "" : `if [ -f ${quote(userFile)} ]; then . ${quote(userFile)}; fi\n`;
  const exports = vars(dir).map(([name, value]) => `  export ${name}=${quote(value)}\n`);
  return `${user}if [ "\${${sandboxedVar}:-}" = 1 ]; then\n${exports.join("")}fi\n`;
}

function quote(v: string): string {
  return `'${v.replaceAll("'", `'\\''`)}'`;
}

// prepareToolCache は置き場を作り、envFile を書く。できないか、置き場が本物のフォルダでなければ(リンクなど)、ConflictError を投げる。
// 利用者のファイルは、作業場所で指すものが変わらないよう、絶対パスのときだけ流す。
// 同じ中身なら書かない。起動が重なってもぶつからないよう、一時ファイルの名前は毎回変える。
export async function prepareToolCache(t: ToolCache, userFile: string): Promise<void> {
  // エージェントの Bash から起動されたアプリには、自分のファイルが渡っている。流すと終わらない
  const script = envScript(t.dir, userFile === t.envFile || !path.isAbsolute(userFile) ? "" : userFile);
  const tmp = `${t.envFile}.${randomUUID()}.tmp`;
  try {
    await mkdir(t.dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(t.dir)).isDirectory()) throw new Error(`${t.dir} がフォルダではありません`);
    if ((await readFile(t.envFile, "utf8").catch(() => "")) === script) return;
    await mkdir(path.dirname(t.envFile), { recursive: true, mode: 0o750 });
    await writeFile(tmp, script, { mode: 0o600 });
    await rename(tmp, t.envFile);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw new ConflictError(`エージェント用の道具のキャッシュを用意できません: ${errorText(e)}`, { cause: e });
  }
}
