// ワークスペースの値と集約(Go の internal/domain/workspace に当たる)。
import { quote, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type * as repo from "../repo/repo";

// Name のコンストラクタはクラスの外から呼べないので、モジュールの中の生成だけをここで受け取る
let create: (value: string) => Name;

// ワークスペース名。ディレクトリ名になるので "/" や先頭の "." は使えない。
export class Name {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    create = (value) => new Name(value);
  }

  toString(): string {
    return this.value;
  }

  equals(other: Name): boolean {
    return this.value === other.value;
  }
}

export function newName(raw: string): Name {
  if (raw === "" || raw.includes("/") || raw.startsWith(".")) {
    throw new ValidationError(`ワークスペースの名前 ${quote(raw)} は使えません`);
  }
  return create(raw);
}

// タスクを置くディレクトリと、そこで扱うリポジトリの集まり。
export type Workspace = {
  readonly name: Name;
  readonly dir: fspath.Abs;
  readonly repos: readonly repo.Path[];
};

// Go の strings.Compare と同じく、コードポイントの順で比べる。
// JS の < は UTF-16 の単位で比べるので、絵文字と U+E000 以降の文字の順が Go と逆になる。
function compare(a: string, b: string): number {
  const ra = [...a];
  const rb = [...b];
  for (let i = 0; i < ra.length && i < rb.length; i++) {
    const d = (ra[i]?.codePointAt(0) ?? 0) - (rb[i]?.codePointAt(0) ?? 0);
    if (d !== 0) return d;
  }
  return ra.length - rb.length;
}

const lower = (s: string) => Array.from(s, (r) => r.toLowerCase()).join("");

// repos の重複(大文字と小文字を区別しない)を除き、文字列順に並べたワークスペースを返す。
export function open(name: Name, dir: fspath.Abs, repos: readonly repo.Path[]): Workspace {
  // equals でまとめるので、大文字と小文字を区別せずに並べ、同じものを隣に寄せる
  const sorted = [...repos].sort(
    (a, b) => compare(lower(a.toString()), lower(b.toString())) || compare(a.toString(), b.toString()),
  );
  const unique = sorted.filter((p, i) => {
    const prev = sorted[i - 1];
    return prev === undefined || !p.equals(prev);
  });
  return { name, dir, repos: unique };
}
