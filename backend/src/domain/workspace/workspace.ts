// ワークスペースの値と集約。
import { ConflictError, quote, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type * as repo from "../repo/repo";
import { compare, equalFold, toLower } from "../strings";
import type { Group } from "./group";
import { newTitle, type Title } from "./title";

// workspace.policy.section のように呼べるようにする
export * as policy from "./policy";
export {
  addGroup,
  type Group,
  GroupID,
  GroupTitle,
  newGroupID,
  newGroupTitle,
  parseGroupID,
  removeGroup,
  renameGroup,
  requireGroup,
} from "./group";
export { newTitle, Title } from "./title";

// Name のコンストラクタはクラスの外から呼べないので、モジュールの中の生成だけをここで受け取る
let create: (value: string) => Name;

// 作ったときのワークスペース名。あとで変わらず、ワークスペースを指すのに使う。ディレクトリ名になるので "/" や先頭の "." は使えない。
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
// title はあとで付けた表示名。付けていなければ undefined で、name を見せる(displayName)。
export type Workspace = {
  readonly name: Name;
  readonly dir: fspath.Abs;
  readonly repos: readonly repo.Path[];
  readonly specReview: boolean;
  readonly sandbox: boolean;
  readonly title: Title | undefined;
  readonly groups: readonly Group[];
};

// 保存データが壊れていて読めないワークスペース。読み取れた文字列だけを、確かめずに持つ。
export type Unreadable = {
  // 作ったときの名前。
  readonly name: string | undefined;
  readonly title: string | undefined;
  readonly reason: string; // 読めない理由(ログに出す)
};

// 画面に見せる名前。表示名が無いか使えなければ、作ったときの名前。どちらも無ければ undefined。
export function unreadableName(u: Unreadable): string | undefined {
  if (u.title === undefined) return u.name;
  try {
    return newTitle(u.title).toString();
  } catch (e) {
    if (e instanceof ValidationError) return u.name;
    throw e;
  }
}

// repos の重複(大文字と小文字を区別しない)を除き、文字列順に並べたワークスペースを返す。
// spec の承認は省けば求め、サンドボックスは省けば使う。
export function open(
  name: Name,
  dir: fspath.Abs,
  repos: readonly repo.Path[],
  specReview = true,
  sandbox = true,
  title?: Title,
  groups: readonly Group[] = [],
): Workspace {
  // equals でまとめるので、大文字と小文字を区別せずに並べ、同じものを隣に寄せる
  const sorted = [...repos].sort(
    (a, b) => compare(toLower(a.toString()), toLower(b.toString())) || compare(a.toString(), b.toString()),
  );
  const unique = sorted.filter((p, i) => {
    const prev = sorted[i - 1];
    return prev === undefined || !p.equals(prev);
  });
  return { name, dir, repos: unique, specReview, sandbox, title, groups: [...groups] };
}

// spec の承認を求めるかを on にしたコピーを返す。
export function withSpecReview(w: Workspace, on: boolean): Workspace {
  return { ...w, specReview: on };
}

// サンドボックスを使うかを on にしたコピーを返す。
export function withSandbox(w: Workspace, on: boolean): Workspace {
  return { ...w, sandbox: on };
}

// 画面に見せる名前。表示名を付けていなければ、作ったときの名前。
export function displayName(w: Workspace): string {
  return (w.title ?? w.name).toString();
}

// 表示名を title にしたコピーを返す。作ったときの名前と同じなら「付けていない」に戻す。
// all のうちほかのワークスペースが、大文字と小文字を区別せずに同じ名前を見せていれば ConflictError を投げる。
export function rename(w: Workspace, title: Title, all: readonly Workspace[]): Workspace {
  if (all.some((o) => !o.name.equals(w.name) && equalFold(displayName(o), title.toString()))) {
    throw new ConflictError(sameName(title.toString()));
  }
  return { ...w, title: title.toString() === w.name.toString() ? undefined : title };
}

// name で新しく作れなければ ConflictError を投げる。読めないもの(broken)の名前とも比べる(直したときに重ならないように)。all が見せている名前のほか、作ったときの名前とも、
// 大文字と小文字を区別せずに比べる(名前を変えても、フォルダと記録は作ったときの名前のまま残るため)。
export function requireCreatable(name: Name, all: readonly Workspace[], broken: readonly Unreadable[]): void {
  const raw = name.toString();
  if (broken.some((u) => [u.name, unreadableName(u)].some((n) => n !== undefined && equalFold(n, raw)))) {
    throw new ConflictError(sameName(raw));
  }
  if (all.some((o) => equalFold(displayName(o), raw))) throw new ConflictError(sameName(raw));
  const holder = all.find((o) => equalFold(o.name.toString(), raw));
  if (holder !== undefined) {
    throw new ConflictError(`『${raw}』は、ワークスペース『${displayName(holder)}』が作ったときの名前なので使えません`);
  }
}

function sameName(name: string): string {
  return `同じ名前のワークスペースがあります: ${name}`;
}
