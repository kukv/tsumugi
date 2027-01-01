// codex の実行ファイルと版の確かめ。
import { ConflictError, errorText } from "../../../domain/errors";
import { exitStatus, lookPath, run, withTimeout } from "../../proc/proc";

// エージェントを起動できる最も古い Codex の版。動作を確かめた版でもある。
// dynamicTools や thread/revert などの実験的な要求を使うので、古い版では動きを保証できない。
export const minVersion = "0.180.0";

const versionTimeout = 10_000;

const errNoExe =
  'codex.exe が見つかりません。npm で入れた Codex（codex.cmd）は起動できません。PowerShell で powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex" を実行して Codex をインストールし、tsumugi を再起動してください。';

// executable は codex の実行ファイルの絶対パス。見つからなければ ConflictError。
// Windows の lookPath は .exe だけを探す(npm の codex.cmd は起こさない)ので、.exe が入る公式の入れ方を案内する。
export function executable(bin: string): string {
  try {
    return lookPath(bin);
  } catch (cause) {
    if (process.platform === "win32") throw new ConflictError(errNoExe, { cause });
    throw cannotRun(errorText(cause));
  }
}

// requireMinVersion は exe の版が minVersion 以上かを確かめる。古いか、読めないか、実行できなければ ConflictError。
// 呼び出し元の取り消しは signal.reason で投げる。
export async function requireMinVersion(exe: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  let res;
  try {
    res = await run(exe, ["--version"], { signal: withTimeout(signal, versionTimeout) });
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw cannotRun(`${exe} --version: ${errorText(e)}`);
  }
  if (res.code !== 0) throw cannotRun(`${exe} --version: ${exitStatus(res.code)}`);
  // 例: "codex-cli 0.180.0"、"codex-cli 0.181.0-alpha.2"
  const got = /(?:^|\s)(\d+\.\d+\.\d+)(-\S+)?\s*$/.exec(res.stdout);
  if (got?.[1] !== undefined && atLeast(got[1], got[2] !== undefined)) return;
  throw new ConflictError(
    `Codex のバージョンが古いため、エージェントを起動できません（${minVersion} 以降が必要です。現在は ${got?.[0].trim() ?? "不明"}）。Codex を更新してください。`,
  );
}

function cannotRun(cause: string): ConflictError {
  return new ConflictError(`Codex（codex）を実行できません。インストールと PATH を確認してください: ${cause}`);
}

// atLeast は v が minVersion 以上か。試用版(pre)は、同じ番号の正式な版より古いとみなす。
function atLeast(v: string, pre: boolean): boolean {
  const a = v.split(".").map(Number);
  const b = minVersion.split(".").map(Number);
  const i = a.findIndex((x, k) => x !== b[k]);
  return i < 0 ? !pre : (a[i] ?? 0) > (b[i] ?? 0);
}
