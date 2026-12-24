// ワークスペースの値と集約(Go の internal/domain/workspace に当たる)。
import { quote, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type * as repo from "../repo/repo";
import { compare, toLower } from "../strings";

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

// repos の重複(大文字と小文字を区別しない)を除き、文字列順に並べたワークスペースを返す。
export function open(name: Name, dir: fspath.Abs, repos: readonly repo.Path[]): Workspace {
  // equals でまとめるので、大文字と小文字を区別せずに並べ、同じものを隣に寄せる
  const sorted = [...repos].sort(
    (a, b) => compare(toLower(a.toString()), toLower(b.toString())) || compare(a.toString(), b.toString()),
  );
  const unique = sorted.filter((p, i) => {
    const prev = sorted[i - 1];
    return prev === undefined || !p.equals(prev);
  });
  return { name, dir, repos: unique };
}
