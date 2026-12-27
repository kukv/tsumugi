// ワークスペースの値と集約。
import { quote, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type * as repo from "../repo/repo";
import { compare, toLower } from "../strings";

// workspace.policy.section のように呼べるようにする
export * as policy from "./policy";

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
// specReview は、エージェントに実装の前の spec の承認を求めるか。
// sandbox は、エージェントをサンドボックスの中で動かすか。
export type Workspace = {
  readonly name: Name;
  readonly dir: fspath.Abs;
  readonly repos: readonly repo.Path[];
  readonly specReview: boolean;
  readonly sandbox: boolean;
};

// repos の重複(大文字と小文字を区別しない)を除き、文字列順に並べたワークスペースを返す。
// spec の承認は省けば求め、サンドボックスは省けば使う。
export function open(
  name: Name,
  dir: fspath.Abs,
  repos: readonly repo.Path[],
  specReview = true,
  sandbox = true,
): Workspace {
  // equals でまとめるので、大文字と小文字を区別せずに並べ、同じものを隣に寄せる
  const sorted = [...repos].sort(
    (a, b) => compare(toLower(a.toString()), toLower(b.toString())) || compare(a.toString(), b.toString()),
  );
  const unique = sorted.filter((p, i) => {
    const prev = sorted[i - 1];
    return prev === undefined || !p.equals(prev);
  });
  return { name, dir, repos: unique, specReview, sandbox };
}

// spec の承認を求めるかを on にしたコピーを返す。
export function withSpecReview(w: Workspace, on: boolean): Workspace {
  return { ...w, specReview: on };
}

// サンドボックスを使うかを on にしたコピーを返す。
export function withSandbox(w: Workspace, on: boolean): Workspace {
  return { ...w, sandbox: on };
}
