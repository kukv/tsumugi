// origin を読み、GitHub のリポジトリかを決める(Go の internal/infra/github/remote.go に当たる)。
// GitHub のメソッドの本体。github.ts の GitHub から 1 行で呼ぶ。
import { ConflictError, ValidationError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { equalFold, toLower, trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { exitStatus, message } from "../proc/proc";
import type { Run } from "./github";

function errNoOrigin(): ConflictError {
  return new ConflictError("origin がありません");
}

// remote は repoDir の本体の origin を読み、GitHub のリポジトリかを決める。
// github.com(ssh.github.com を含む)なら gh に聞かない。ほかのホストは gh がログインしているかで決め、
// gh が無いなど判定できないときは「GitHub ではない」と決めつけずに投げる。
// ローカルのパスなど、URL の形が分からない origin は GitHub ではない。
export async function remote(run: Run, repoDir: fspath.Abs, signal?: AbortSignal): Promise<outcome.Remote> {
  const raw = await originURL(repoDir, signal);
  let host: string;
  let owner: string;
  let name: string;
  try {
    ({ host, owner, name } = outcome.parseOriginURL(raw));
  } catch (e) {
    // 形の分からない origin は GitHub ではない
    if (e instanceof ValidationError) return outcome.newRemote("", "", "", false);
    throw e;
  }
  if (isGitHubCom(host)) {
    // gh の -R に ssh.github.com や大文字のホストを渡さないよう、github.com にそろえる
    return outcome.newRemote("github.com", owner, name, true);
  }
  try {
    await run(["auth", "status", "--hostname", host], signal);
  } catch (e) {
    if (toLower(message(e)).includes("not logged in")) return outcome.newRemote(host, owner, name, false);
    throw e;
  }
  return outcome.newRemote(host, owner, name, true);
}

function isGitHubCom(host: string): boolean {
  return equalFold(host, "github.com") || equalFold(host, "ssh.github.com");
}

// originURL は本体の origin の URL を、url.<base>.insteadOf の書き換えを反映して読む。
// --git-dir を指定して、.git が壊れていても親のリポジトリを探しに行かないようにする。
// 取り消されたときは包まずに signal.reason で投げる。
async function originURL(repoDir: fspath.Abs, signal?: AbortSignal): Promise<string> {
  let r: proc.RunResult;
  try {
    r = await proc.run("git", ["--git-dir", repoDir.join(".git").toString(), "remote", "get-url", "origin"], {
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ConflictError(`origin を読めませんでした: ${message(e)}`, { cause: e });
  }
  // 終了コード 2 は origin が無い
  if (r.code === 2) throw errNoOrigin();
  if (r.code !== 0) {
    const reason = r.stderr.length > 0 ? trimSpace(r.stderr) : exitStatus(r.code);
    throw new ConflictError(`origin を読めませんでした: ${reason}`);
  }
  const url = trimSpace(r.stdout);
  if (url === "") throw errNoOrigin();
  return url;
}
