// Linux で、読ませない場所が別の道からも見えるマウントを探す。
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { ConflictError, errorText } from "../../../domain/errors";
import { withTimeout } from "../../proc/proc";

const lookTimeout = 5000;

// 大文字と小文字を区別し、別の名前(Windows の短い名前)も持たない fs。ほかは、書き方を変えたパスが覆いをすり抜けうる。
const exactFs = new Set(["ext2", "ext3", "ext4", "btrfs", "xfs", "tmpfs", "ramfs", "overlay", "zfs", "f2fs"]);

// device は fs を見分ける番号、root は fs の中の、マウントした元のフォルダ。
type Mount = { readonly device: string; readonly root: string; readonly point: string; readonly type: string };

// hiddenPlaces は、secrets のほかに読ませない場所を返す。secrets は、もうあるフォルダの絶対パス。
// - 同じものが見える別の場所(WSL は / を /mnt/wslg/distro にも見せる)。
// - / の全体を見せるマウント(ほかの道具がふだんのパスの側で隠したものも、そこから見えるため)。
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
      `サンドボックスで隠す場所が別のマウントから見えないかを確かめられないため、エージェントを起動できません: ${errorText(e)}`,
      { cause: e },
    );
  }
}

async function look(secrets: readonly string[], mountinfo: string): Promise<string[]> {
  const mounts = parseMounts(await readFile(mountinfo, "latin1"));
  if (mounts.length === 0) throw new Error(`${mountinfo} にマウントがありません`);
  const found = await Promise.all(secrets.flatMap((s) => mounts.map((m) => seenIn(m, s, mounts))));
  const out = [...new Set([...(await wholeRoots(mounts, mountinfo)), ...found.flat()])];
  if (out.includes("/")) throw new Error("鍵が、大文字と小文字を区別しない / にあります");
  return out;
}

// wholeRoots は、/ の全体が中に見えるマウントの場所を返す。中に重なったマウントも一緒に隠れるよう、マウントの場所ごと返す。
// 上に別のものが重なって見えないマウントは除く。確かめられないものは除かない。
async function wholeRoots(mounts: readonly Mount[], mountinfo: string): Promise<string[]> {
  const tops = mounts.filter((m) => m.point === "/");
  if (tops.length === 0) throw new Error(`${mountinfo} に / のマウントがありません`);
  const want = await idOf("/");
  if (want === undefined) throw new Error("/ を調べられません");
  const found = await Promise.all(
    tops.flatMap((top) =>
      mounts.map(async (m) => {
        const rest = m.device === top.device ? below(m.root, top.root) : undefined;
        if (m.point === "/" || rest === undefined) return [];
        const id = await idOf(path.join(m.point, rest));
        return id === undefined || id === want || !exactFs.has(m.type) ? [m.point] : [];
      }),
    ),
  );
  return found.flat();
}

// parseMounts は mountinfo の行(番号 親の番号 装置 元のフォルダ マウントした場所 … - 種類 …)を読む。text はバイトのまま(latin1)で渡す。
// 場所は、空白などだけが \040 の形で、ほかはバイトのまま入っている。UTF-8 として読めなければ投げる(違う場所を隠さないため)。
export function parseMounts(text: string): Mount[] {
  return text.split("\n").flatMap((line) => {
    const [before = "", after = ""] = line.split(" - ");
    const [, , device, root, point] = before.split(" ");
    if (device === undefined || root === undefined || point === undefined) return [];
    return [{ device, root: unescape(root), point: unescape(point), type: after.split(" ")[0] ?? "" }];
  });
}

function unescape(v: string): string {
  const plain = v.replaceAll(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(plain, "latin1"));
  } catch (e) {
    throw new Error("UTF-8 として読めない名前のマウントがあります", { cause: e });
  }
}

// below は、at が dir か dir の下なら、dir からの続き(dir そのものは空)を返す。
function below(dir: string, at: string): string | undefined {
  if (dir === "/" || at === dir) return at.slice(dir.length);
  return at.startsWith(`${dir}/`) ? at.slice(dir.length + 1) : undefined;
}

// placedIn は、real(鍵の置き場所)がマウント m の下で見える場所を、fs の中での位置から計算して返す。
// real を含むマウントが重なっているときは、どれが上かを決めずに全部で計算する(違うものは、呼ぶ側が番号で落とす)。
// inner は、m が real の中のフォルダをマウントしたもので、m の全体が鍵の一部であること。
function placedIn(m: Mount, real: string, mounts: readonly Mount[]): { at: string; inner: boolean }[] {
  return mounts.flatMap((c): { at: string; inner: boolean }[] => {
    const rest = c.device === m.device ? below(c.point, real) : undefined;
    if (rest === undefined) return [];
    const position = path.join(c.root, rest);
    const down = below(m.root, position);
    if (down !== undefined) return [{ at: path.join(m.point, down), inner: false }];
    return below(position, m.root) === undefined ? [] : [{ at: m.point, inner: true }];
  });
}

// seenIn は、マウント m の下で secret が見える場所を返す。マウントは secret の途中のフォルダからのこともあるので、
// fs の中での位置から計算し、それに頼らず、secret の後ろ側のどの部分でも探す(fs の番号が分かれる作りのため)。
async function seenIn(m: Mount, secret: string, mounts: readonly Mount[]): Promise<string[]> {
  const real = await realpath(secret);
  const want = await idOf(real);
  if (want === undefined) throw new Error(`${secret} がありません`);
  const names = real.split("/").filter((n) => n !== "");
  const out: string[] = [];
  for (const { at, inner } of placedIn(m, real, mounts)) {
    const id = await idOf(at);
    if (id === undefined) continue;
    if (!exactFs.has(m.type)) return [m.point];
    if (below(real, at) === undefined && (inner || id === want)) out.push(at);
  }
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
