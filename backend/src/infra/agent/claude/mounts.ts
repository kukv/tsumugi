// Linux で、読ませない場所が別の道からも見えるマウントを探す。
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { ConflictError, errorText } from "../../../domain/errors";
import { withTimeout } from "../../proc/proc";

const lookTimeout = 5000;

// hiddenPlaces は、secrets と同じものが見える別の場所を返す(WSL は / を /mnt/wslg/distro にも見せる)。secrets は、もうあるフォルダの絶対パス。
// マウントは /proc/self/mountinfo から探し、確かめられなければ ConflictError を投げる。呼び出し元の取り消しは signal.reason で投げる。
export async function hiddenPlaces(
  secrets: readonly string[],
  signal?: AbortSignal,
  mountinfo = "/proc/self/mountinfo",
): Promise<string[]> {
  const limit = withTimeout(signal, lookTimeout);
  const late = new Promise<never>((_, reject) => {
    if (limit.aborted) reject(limit.reason);
    limit.addEventListener("abort", () => reject(limit.reason), { once: true });
  });
  try {
    return await Promise.race([look(secrets, mountinfo), late]);
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw new ConflictError(
      `リモート接続の鍵が別の場所から見えないかを確かめられないため、エージェントを起動できません: ${errorText(e)}`,
      { cause: e },
    );
  }
}

async function look(secrets: readonly string[], mountinfo: string): Promise<string[]> {
  if (secrets.length === 0) return [];
  const mounts = parseMounts(await readFile(mountinfo, "utf8"));
  if (mounts.length === 0) throw new Error(`${mountinfo} にマウントがありません`);
  const found = await Promise.all(secrets.flatMap((s) => mounts.map((m) => seenIn(m, s))));
  return [...new Set(found.flat())];
}

// parseMounts は mountinfo から、マウントした場所(5 番目の項目)を取り出す。空白などは \040 の形で入っている。
export function parseMounts(text: string): string[] {
  return text.split("\n").flatMap((line) => {
    const point = line.split(" ")[4];
    if (point === undefined) return [];
    const plain = point.replaceAll(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
    return [Buffer.from(plain, "latin1").toString("utf8")];
  });
}

// seenIn は、マウントした場所 point の下で secret が見える場所を返す。マウントは secret の途中のフォルダからのこともあるので、
// secret の後ろ側のどの部分でも探す。
async function seenIn(point: string, secret: string): Promise<string[]> {
  const real = await realpath(secret);
  const want = await idOf(real);
  if (want === undefined) throw new Error(`${secret} がありません`);
  const names = real.split("/").filter((n) => n !== "");
  const out: string[] = [];
  for (let i = 0; i <= names.length; i++) {
    const at = path.join(point, ...names.slice(i));
    if (at !== real && (await idOf(at)) === want) out.push(at);
  }
  return out;
}

// idOf は、フォルダを見分ける番号。無いか、この利用者には届かない(サンドボックスの中からも届かない)なら undefined。
async function idOf(p: string): Promise<string | undefined> {
  try {
    const st = await stat(p, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch (e) {
    const { code } = e as { code?: string };
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ENOTCONN", "ELOOP", "ENAMETOOLONG"].includes(code ?? ""))
      return undefined;
    throw e;
  }
}
