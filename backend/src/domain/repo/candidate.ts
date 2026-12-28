// 置き場所の下で見つかったリポジトリ。
import { NotFoundError, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import { equalFold } from "../strings";
import { fromDir, type Path } from "./repo";

// 見つかったリポジトリを選べない理由。
export type Problem =
  | "" // 選べる
  | "bad_name" // フォルダ名がエージェント名の規則に合わない
  | "no_origin"; // origin が無い

// タスクで選べるかを返す。
export function selectable(p: Problem): boolean {
  return p === "";
}

// 画面に添える理由。選べるときは空文字。
export function message(p: Problem): string {
  switch (p) {
    case "bad_name":
      return "フォルダ名に使えない文字があります";
    case "no_origin":
      return "origin がありません";
    case "":
      return "";
    default:
      return p satisfies never;
  }
}

// 置き場所の下で見つかったリポジトリ。path は problem が bad_name のとき undefined。
export class Candidate {
  readonly dir: fspath.Abs;
  readonly path: Path | undefined;
  readonly problem: Problem;

  constructor(init: { readonly dir: fspath.Abs; readonly path: Path | undefined; readonly problem: Problem }) {
    this.dir = init.dir;
    this.path = init.path;
    this.problem = init.problem;
  }

  // 画面に出す見出し(repo.label と同じ規則)。名前が不正で path が無くても、dir から作る。
  label(roots: readonly fspath.Abs[]): string {
    return dirLabel(this.dir, roots);
  }
}

// dir のリポジトリを選べるかを決める。フォルダ名を先に見て、そのあと origin を見る。
export function judge(dir: fspath.Abs, hasOrigin: boolean): Candidate {
  let path: Path;
  try {
    path = fromDir(dir);
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
    return new Candidate({ dir, path: undefined, problem: "bad_name" });
  }
  return new Candidate({ dir, path, problem: hasOrigin ? "" : "no_origin" });
}

// ref(本体の絶対パスかフォルダ名)の指すリポジトリを返す。
// 絶対パスは候補を見ない(画面で選ぶのと同じく、置き場所の外でもよい)。
// フォルダ名は大文字と小文字を区別せず、候補がちょうど 1 つで、選べるものだけを返す。
export function resolve(ref: string, cs: readonly Candidate[]): Path {
  let abs: fspath.Abs | undefined;
  try {
    abs = fspath.newAbs(ref);
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
  }
  if (abs !== undefined) return fromDir(abs);

  // bad_name の候補は path が無く、名前を持たない
  const hits = cs.flatMap(({ path, problem }) =>
    path !== undefined && equalFold(path.name(), ref) ? [{ path, problem }] : [],
  );
  const [hit, ...rest] = hits;
  if (hit === undefined) {
    throw new NotFoundError(`置き場所の下にリポジトリがありません: ${ref}`);
  }
  if (rest.length > 0) {
    const paths = hits.map((c) => c.path.toString()).join(", ");
    throw new ValidationError(`同じ名前のリポジトリが複数あります。絶対パスで指定してください: ${paths}`);
  }
  if (!selectable(hit.problem)) {
    throw new ValidationError(`${message(hit.problem)}: ${hit.path.toString()}`);
  }
  return hit.path;
}

// dir の見出し(repo.label と同じ規則)を返す。repo の中(repo.ts と Candidate.label)だけで使う。
// 窓口(repo.ts)から出さないためにここに置く。
export function dirLabel(dir: fspath.Abs, roots: readonly fspath.Abs[]): string {
  const sep = fspath.separator;
  for (const root of roots) {
    const rel = root.rel(dir);
    if (rel === undefined || rel === ".." || rel.startsWith(".." + sep)) continue;
    const base = root.base();
    if (rel === ".") return base;
    // 根の base は区切り文字そのものなので、重ねない
    return base === sep ? base + rel : base + sep + rel;
  }
  return dir.toString();
}
