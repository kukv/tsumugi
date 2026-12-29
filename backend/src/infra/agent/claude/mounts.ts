// Linux で、読ませない場所が別の道からも見えるマウントを探す。
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { ConflictError, errorText } from "../../../domain/errors";
import { withTimeout } from "../../proc/proc";

const lookTimeout = 5000;

// 大文字と小文字を区別し、別の名前(Windows の短い名前)も持たない fs。ほかは、書き方を変えたパスが覆いをすり抜けうる。
const exactFs = new Set(["ext2", "ext3", "ext4", "btrfs", "xfs", "tmpfs", "ramfs", "overlay", "zfs", "f2fs"]);

type Mount = { readonly point: string; readonly type: string };

// hiddenPlaces は、secrets のほかに読ませない場所を返す。secrets は、もうあるフォルダの絶対パス。
// - 同じものが見える別の場所(WSL は / を /mnt/wslg/distro にも見せる)。
// - secrets の見えるマウントが exactFs でなければ、その全体(WSL から見た Windows のドライブ)。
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
  const out = [...new Set(found.flat())];
  if (out.includes("/")) throw new Error("鍵が、大文字と小文字を区別しない / にあります");
  return out;
}

// parseMounts は mountinfo の行(… マウントした場所 … - 種類 …)を読む。空白などは \040 の形で入っている。
export function parseMounts(text: string): Mount[] {
  return text.split("\n").flatMap((line) => {
    const [before = "", after = ""] = line.split(" - ");
    const point = before.split(" ")[4];
    if (point === undefined) return [];
    const plain = point.replaceAll(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
    return [{ point: Buffer.from(plain, "latin1").toString("utf8"), type: after.split(" ")[0] ?? "" }];
  });
}

// seenIn は、マウント m の下で secret が見える場所を返す。マウントは secret の途中のフォルダからのこともあるので、
// secret の後ろ側のどの部分でも探す。
async function seenIn(m: Mount, secret: string): Promise<string[]> {
  const real = await realpath(secret);
  const want = await idOf(real);
  if (want === undefined) throw new Error(`${secret} がありません`);
  const names = real.split("/").filter((n) => n !== "");
  const out: string[] = [];
  for (let i = 0; i <= names.length; i++) {
    const rest = names.slice(i);
    const at = path.join(m.point, ...rest);
    const id = await idOf(at);
    if (id === undefined) continue;
    if (exactFs.has(m.type)) {
      if (id === want && at !== real) out.push(at);
    } else if (id === want || rest.length >= 2) {
      // 番号の当てにならない fs では、親と自分の名前があれば同じものとみなす
      return [m.point];
    }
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
