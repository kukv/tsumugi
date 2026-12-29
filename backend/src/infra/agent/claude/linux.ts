// Linux(WSL を含む)でサンドボックスを掛ける前の確かめと支度。
import { mkdir } from "node:fs/promises";
import { ConflictError, errorText } from "../../../domain/errors";
import { trimSpace } from "../../../domain/strings";
import { exitStatus, lookPath, run, withTimeout } from "../../proc/proc";
import { hiddenPlaces } from "./mounts";

const install =
  "ターミナルで `sudo apt-get install bubblewrap socat` を実行してから、やり直してください（Ubuntu と Debian の場合）。";

// 試しに動かした bwrap を待つ上限。
const tryTimeout = 5000;

// prepareLinuxSandbox は、サンドボックスに要る bwrap と socat があり、bwrap が動くことを確かめ、
// caches と secrets のフォルダを作る(Linux では、無いフォルダを指定すると、書けなかったり身代わりの空のファイルが残ったりする)。
// secrets のほかに Bash に見せない場所(mounts.ts)を返す。
// 掛けられないときは、入れ方か確かめ方を添えた ConflictError を投げる。呼び出し元の取り消しは signal.reason で投げる。
export async function prepareLinuxSandbox(
  caches: readonly string[],
  secrets: readonly string[],
  signal?: AbortSignal,
  mountinfo?: string,
): Promise<readonly string[]> {
  const missing = [
    ["bwrap", "bubblewrap"],
    ["socat", "socat"],
  ].flatMap(([cmd = "", name = ""]) => (found(cmd) ? [] : [name]));
  if (missing.length > 0) {
    throw new ConflictError(
      `サンドボックスに必要な ${missing.join(" と ")} が見つからないため、エージェントを起動できません。${install}`,
    );
  }
  const why = await tryBwrap(signal);
  if (why !== "") {
    throw new ConflictError(
      `サンドボックス（bubblewrap）を動かせないため、エージェントを起動できません。WSL なら WSL 2 か、Ubuntu 24.04 以降なら AppArmor が bubblewrap を止めていないかを確認してください: ${why}`,
    );
  }
  for (const dir of secrets) await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const dir of caches) {
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
    } catch (e) {
      // 使わない道具のキャッシュかもしれないので、起動は止めない
      console.warn("キャッシュのフォルダを作れません", { dir, err: errorText(e) });
    }
  }
  return hiddenPlaces(secrets, signal, mountinfo);
}

function found(cmd: string): boolean {
  try {
    lookPath(cmd);
    return true;
  } catch {
    return false;
  }
}

// tryBwrap は、名前空間を分けて何もしないコマンドを動かしてみる。動けば空、動かなければ理由を返す。
async function tryBwrap(signal?: AbortSignal): Promise<string> {
  const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-pid", "--unshare-net", "true"];
  try {
    const r = await run("bwrap", args, { signal: withTimeout(signal, tryTimeout) });
    return r.code === 0 ? "" : trimSpace(r.stderr) || exitStatus(r.code);
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    return errorText(e);
  }
}
