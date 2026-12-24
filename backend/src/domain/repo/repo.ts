// 本体の絶対パスで表すリポジトリの値オブジェクト(Go の internal/domain/repo に当たる)。
import { equalFold } from "../equalfold";
import { quote, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";

// Go では candidate.go も同じ repo パッケージなので、repo.judge のように呼べるようにする
export * from "./candidate";

// Path のコンストラクタはクラスの外から呼べないので、モジュールの中の生成だけをここで受け取る
let create: (value: fspath.Abs) => Path;

// リポジトリの本体の絶対パス。空の値(zeroPath)は「リポジトリ無し」。
export class Path {
  private readonly value: fspath.Abs;

  private constructor(value: fspath.Abs) {
    this.value = value;
  }

  static {
    create = (value) => new Path(value);
  }

  // 本体のディレクトリ。
  dir(): fspath.Abs {
    return this.value;
  }

  // 本体の絶対パス。
  toString(): string {
    return this.value.toString();
  }

  // フォルダ名(worktree のディレクトリ名とエージェント名になる)。
  name(): string {
    return this.value.base();
  }

  // 親フォルダ名。名前がぶつかったときの付け直しに使う。
  parent(): string {
    return this.value.dir().base();
  }

  // 同じリポジトリかを返す。
  // macOS の APFS と Windows の NTFS は大文字と小文字を区別しないので、区別せずに比べる。
  equals(other: Path): boolean {
    return equalFold(this.toString(), other.toString());
  }

  isZero(): boolean {
    return this.value.isZero();
  }
}

// 「リポジトリ無し」の値(Go の repo.Path{})。
export const zeroPath: Path = create(fspath.zeroAbs);

// 絶対パスで、フォルダ名が [A-Za-z0-9._-]+ であることを確かめる。
// フォルダ名は worktree のディレクトリ名とエージェント名になるので、エージェント名と同じ規則にする。
export function newPath(raw: string): Path {
  let dir: fspath.Abs;
  try {
    dir = fspath.newAbs(raw);
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
    throw new ValidationError(`リポジトリは絶対パスで指定してください: ${quote(raw)}`);
  }
  return fromDir(dir);
}

// dir をリポジトリの本体とみなす。規則は newPath と同じ。
export function fromDir(dir: fspath.Abs): Path {
  if (dir.isZero() || !validName(dir.base())) {
    throw new ValidationError(`リポジトリのフォルダ名に使えない文字があります: ${quote(dir.toString())}`);
  }
  return create(dir);
}

function validName(s: string): boolean {
  return s !== "." && s !== ".." && /^[A-Za-z0-9._-]+$/.test(s);
}

// 画面に出す見出し。p を含む最初の置き場所のフォルダ名 + 相対パス(区切りは OS の区切り文字)を返す。
// どの置き場所にも入らなければ絶対パスそのものを返す。
export function label(p: Path, roots: readonly fspath.Abs[]): string {
  return dirLabel(p.dir(), roots);
}

// dir の見出し(label と同じ規則)を返す。repo の中(candidate.ts)だけで使う。
export function dirLabel(dir: fspath.Abs, roots: readonly fspath.Abs[]): string {
  const sep = fspath.separator;
  for (const root of roots) {
    const rel = root.rel(dir);
    if (!rel.ok || rel.value === ".." || rel.value.startsWith(".." + sep)) continue;
    const base = root.base();
    if (rel.value === ".") return base;
    // 根の base は区切り文字そのものなので、重ねない
    return base === sep ? base + rel.value : base + sep + rel.value;
  }
  return dir.toString();
}
