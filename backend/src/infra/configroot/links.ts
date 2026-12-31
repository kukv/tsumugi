// 設定の写しから、写しの外へ出るリンクを外す。
import { lstat, readdir, readlink, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { compare } from "../../domain/strings";

// Claude Code が設定を読む名前。大文字で持つ。
const settingNames = new Set([".CLAUDE", ".MCP.JSON"]);

// これより多くたどるリンク(輪も)は外す。
const maxLinks = 40;

// dropOutsideLinks は写し dir の .claude と .mcp.json から届くリンクのうち、写しの中で完結しないものを消し、
// その場所(dir からの / 区切り)を返す。リンクだけを消し、行き先には触れない。
// maxSteps は全部のリンクで分け合う、たどる部品の数の上限。長いリンクを並べて起動を長く止めさせないため
// (1 手は数マイクロ秒で、全部でも 1 秒ほど。ふつうのリンクは 1 本 10 手ほど)。使い切ったら、あとのリンクは外す。
export async function dropOutsideLinks(dir: string, signal?: AbortSignal, maxSteps = 100_000): Promise<string[]> {
  const steps = { left: maxSteps };
  const root = await realpath(dir);
  const dropped: string[] = [];
  // all のフォルダは下の全部のリンクを確かめ、ほかは設定の名前を探すだけ。深いフォルダのため、再帰にしない
  const stack = [{ folder: root, all: false }];
  // 輪になったリンクで止まらなくならないように
  const visited = new Set<string>();
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    signal?.throwIfAborted();
    const { folder, all } = next;
    if (all) {
      if (visited.has(folder)) continue;
      visited.add(folder);
    }
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const p = path.join(folder, entry.name);
      // macOS は ſ も s と同じに扱うので、小文字でなく大文字にそろえて比べる
      const check = all || settingNames.has(entry.name.toUpperCase());
      if (entry.isDirectory()) {
        stack.push({ folder: p, all: check });
      } else if (check && entry.isSymbolicLink()) {
        const to = await follow(root, p, steps, signal);
        if (to === undefined) {
          await unlink(p);
          dropped.push(path.relative(root, p).split(path.sep).join("/"));
        } else if (to.isDirectory) {
          stack.push({ folder: to.path, all: true });
        }
      }
    }
  }
  return dropped.toSorted(compare);
}

// follow はリンク link を部品ごとにたどる。最後の行き先だけを見ると、外にある途中のリンクを後で差し替えられるので、
// root の外に一度でも出るか、たどれなければ undefined を返す。
async function follow(
  root: string,
  link: string,
  steps: { left: number },
  signal?: AbortSignal,
): Promise<{ path: string; isDirectory: boolean } | undefined> {
  // たどった先の、root からの部品(リンクは含まない)
  const at = path.relative(root, path.dirname(link)).split(path.sep).filter(Boolean);
  const rest = [path.basename(link)];
  let links = 0;
  let isDirectory = true;
  for (let part = rest.shift(); part !== undefined; part = rest.shift()) {
    signal?.throwIfAborted();
    if (steps.left-- <= 0 || !isDirectory) return undefined;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (at.pop() === undefined) return undefined;
      continue;
    }
    const p = path.join(root, ...at, part);
    let st;
    try {
      st = await lstat(p);
    } catch {
      // 名前が長すぎるなど、どの失敗もたどれないとみなす(リンクは消えるので安全で、起動は断らない)
      return undefined;
    }
    if (st.isSymbolicLink()) {
      if (++links > maxLinks) return undefined;
      const parts = await readlink(p).then(targetParts, () => undefined);
      if (parts === undefined) return undefined;
      rest.unshift(...parts);
    } else {
      at.push(part);
      isDirectory = st.isDirectory();
    }
  }
  // 自分のたどり方と OS の解き方が食い違っても、外を歩かず、外のリンクを消さないよう、OS の答えとも照らす
  const real = await realpath(link).catch(() => undefined);
  if (real === undefined || (real !== root && !real.startsWith(root + path.sep))) return undefined;
  return { path: real, isDirectory };
}

// targetParts はリンクの行き先を部品に分ける。絶対パス(ドライブつきも)と、a/../b の形は undefined
// (Windows は .. を字面で解くので、部品ごとにたどった結果と食い違う)。
function targetParts(target: string): string[] | undefined {
  if (path.parse(target).root !== "") return undefined;
  const parts = target.split(path.sep === "\\" ? /[\\/]/ : "/");
  // Windows は名前の末尾の空白と . を落とすので、.. を隠せる
  if (path.sep === "\\" && parts.some((p) => p !== "." && p !== ".." && /[ .]$/.test(p))) return undefined;
  const named = parts.filter((p) => p !== "" && p !== ".");
  const first = named.findIndex((p) => p !== "..");
  return first !== -1 && named.indexOf("..", first) !== -1 ? undefined : parts;
}
