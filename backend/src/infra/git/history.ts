// エージェントが書ける objects から、コミットの履歴を確かめながら読む。
// git は読むだけのときに中身と SHA を突き合わせないので、偽の object や索引で親を偽れる。
// そこで、バイト列から SHA を計算し直し、合ったものの親だけをたどる。git に聞いた一覧は、何をまとめて読むかの当てにだけ使う。
import { ConflictError } from "../../domain/errors";

// ReadGit は手元の git を流し、標準出力を返す(cat-file --batch の出力は latin1)。
export type ReadGit = (args: readonly string[], stdin: string) => Promise<string>;

// 読む object の上限。どれも、ふだんの push では届かない大きさにする。
export type Limits = { readonly count: number; readonly size: number; readonly total: number };
const defaultLimits: Limits = { count: 50_000, size: 1 << 20, total: 128 << 20 };

type Read = { readonly type: string; readonly body: string };

export class History {
  private readonly git: ReadGit;
  private readonly limits: Limits;

  constructor(git: ReadGit, limits: Limits = defaultLimits) {
    this.git = git;
    this.limits = limits;
  }

  // peel は sha が指すコミットを返す。タグなら先をたどり、コミットを指さなければ commit は undefined。
  // tag は sha そのものがタグのときの中身。
  async peel(sha: string): Promise<{ readonly commit: string | undefined; readonly tag: string | undefined }> {
    let id = sha;
    let tag: string | undefined;
    // タグのタグは、ふつう作られない
    for (let depth = 0; depth < 10; depth++) {
      const o = (await this.read([id])).get(id);
      if (o?.type === "commit") return { commit: id, tag };
      if (o?.type !== "tag") return { commit: undefined, tag };
      tag ??= o.body;
      id = target(o.body, id);
    }
    throw new ConflictError("タグの指す先をたどれません");
  }

  // fresh は、start から届いて tips(origin にあるコミット)のどれからも届かないコミットを、中身を添えて新しい順に返す。
  async fresh(start: string, tips: readonly string[]): Promise<{ readonly id: string; readonly body: string }[]> {
    const known = new Set(tips);
    if (known.has(start)) return [];
    const list = await this.list(["--topo-order"], [start], tips);
    const read = await this.read(list);
    const { seen, edge } = walk([start], read);
    // 読まなかったものは、origin から届くと確かめる。届かなければ、隠されたコミットがある
    let left = [...edge].filter((id) => !known.has(id));
    while (left.length > 0) {
      const found = await this.reached(tips, left);
      // left どうしが祖先と子孫だと、1 回では子孫のほうしか見つからない
      if (found.size === 0) throw broken(left[0] ?? "");
      left = left.filter((id) => !found.has(id));
    }
    return list.filter((id) => seen.has(id)).map((id) => ({ id, body: read.get(id)?.body ?? "" }));
  }

  // descends は、from から親をたどって to に届くか。
  async descends(from: string, to: string): Promise<boolean> {
    return from === to || (await this.reached([from], [to])).has(to);
  }

  // reached は、from のどれかから親をたどって届いた targets を返す。
  private async reached(from: readonly string[], targets: readonly string[]): Promise<Set<string>> {
    const read = await this.read(await this.list(["--ancestry-path"], from, targets));
    const { edge } = walk(
      from.filter((id) => read.has(id)),
      read,
    );
    return new Set(targets.filter((id) => edge.has(id) || from.includes(id)));
  }

  private async list(args: readonly string[], from: readonly string[], not: readonly string[]): Promise<string[]> {
    const max = this.limits.count + 1;
    const out = await this.git(
      ["rev-list", ...args, `--max-count=${max}`, "--stdin"],
      lines([...from, ...not.map((id) => `^${id}`)]),
    );
    return out.split("\n").filter((l) => l !== "");
  }

  // read は ids を読み、中身が SHA と合うことを確かめて返す。
  private async read(ids: readonly string[]): Promise<Map<string, Read>> {
    const got = new Map<string, Read>();
    if (ids.length === 0) return got;
    if (ids.length > this.limits.count) {
      throw new ConflictError(`一度に確かめられるコミットは ${this.limits.count} 個までです。分けて送ってください`);
    }
    // 中身を溜める前に、大きさを見る
    const sizes = (await this.git(["cat-file", "--batch-check"], lines(ids))).split("\n");
    let total = 0;
    for (const [i, id] of ids.entries()) {
      const size = header(sizes[i] ?? "", id).size;
      total += size;
      if (size > this.limits.size || total > this.limits.total) {
        throw new ConflictError(`コミットの説明が大きすぎて確かめられません（${id.slice(0, 12)}）`);
      }
    }
    const out = await this.git(["cat-file", "--batch"], lines(ids));
    let at = 0;
    for (const id of ids) {
      // <SHA> <種類> <長さ>\n<中身>\n
      const end = out.indexOf("\n", at);
      const { type, size } = header(out.slice(at, Math.max(at, end)), id);
      const body = out.slice(end + 1, end + 1 + size);
      if (hash(type, body, id.length) !== id) throw broken(id);
      got.set(id, { type, body });
      at = end + 1 + size + 1;
    }
    return got;
  }
}

function header(line: string, id: string): { type: string; size: number } {
  const [got, type = "", size = ""] = line.split(" ");
  if (got !== id || !/^\d+$/.test(size)) throw broken(id);
  return { type, size: Number(size) };
}

function hash(type: string, body: string, length: number): string {
  const h = new Bun.CryptoHasher(length === 64 ? "sha256" : "sha1");
  h.update(`${type} ${body.length}\0`);
  h.update(Buffer.from(body, "latin1"));
  return h.digest("hex");
}

// walk は from から read の中の親をたどる。seen は通ったもの、edge は read に無くて止まった先。
function walk(from: readonly string[], read: ReadonlyMap<string, Read>): { seen: Set<string>; edge: Set<string> } {
  const seen = new Set<string>();
  const edge = new Set<string>();
  const next = [...from];
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    if (seen.has(id) || edge.has(id)) continue;
    const o = read.get(id);
    if (o === undefined) {
      edge.add(id);
      continue;
    }
    if (o.type !== "commit") throw broken(id);
    seen.add(id);
    next.push(...parents(o.body, id));
  }
  return { seen, edge };
}

const hex = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// parents は、id のコミットの親。git は tree のすぐ後に続く行だけを親とみなすので、ほかの所に parent の見出しがあれば断る。
function parents(body: string, id: string): string[] {
  const end = body.indexOf("\n\n");
  const [tree = "", ...rest] = (end < 0 ? body : body.slice(0, end)).split("\n");
  if (!tree.startsWith("tree ") || !hex.test(tree.slice("tree ".length))) throw broken(id);
  const isParent = (l: string) => l.startsWith("parent");
  const after = rest.findIndex((l) => !isParent(l));
  const own = after < 0 ? rest : rest.slice(0, after);
  if (rest.slice(own.length).some(isParent)) throw broken(id);
  return own.map((l) => {
    const sha = l.slice("parent ".length);
    if (!l.startsWith("parent ") || !hex.test(sha)) throw broken(id);
    return sha;
  });
}

// target は、id のタグが指すもの。git と同じく、1 行目だけを見る。
function target(body: string, id: string): string {
  const line = body.slice(0, Math.max(0, body.indexOf("\n")));
  const sha = line.slice("object ".length);
  if (!line.startsWith("object ") || !hex.test(sha)) throw broken(id);
  return sha;
}

function lines(ids: readonly string[]): string {
  return ids.map((id) => `${id}\n`).join("");
}

function broken(id: string): ConflictError {
  return new ConflictError(
    `リポジトリの中身が壊れているか、書き換えられているため、送れません（${id.slice(0, 12)}）。git fsck で確認してください`,
  );
}
