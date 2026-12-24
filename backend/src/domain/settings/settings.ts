// 利用者が変えられる設定の値(Go の internal/domain/settings に当たる)。
import { ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";

// リポジトリとワークスペースの置き場所。zeroLocations は「未設定」。
export type Locations = {
  readonly repoRoots: readonly fspath.Abs[];
  readonly workspaceRoot: fspath.Abs;
};

// 「未設定」の置き場所(Go の settings.Locations{})。
export const zeroLocations: Locations = { repoRoots: [], workspaceRoot: fspath.zeroAbs };

// Go の strings.EqualFold と同じく、1 文字ずつ大文字と小文字を区別せずに比べる。
// 文字列ごと toLowerCase すると、語末の Σ が ς になるなど 1 文字ずつの比較とずれるため。
function equalFold(a: string, b: string): boolean {
  const ra = [...a];
  const rb = [...b];
  if (ra.length !== rb.length) return false;
  return ra.every((x, i) => {
    const y = rb[i] ?? "";
    return x === y || x.toLowerCase() === y.toLowerCase() || x.toUpperCase() === y.toUpperCase();
  });
}

// リポジトリの置き場所が 0 個か、ワークスペースの置き場所が無ければ ValidationError を投げる。
// 同じリポジトリの置き場所は、大文字と小文字を区別せずに 1 つにまとめる。
export function newLocations(repoRoots: readonly fspath.Abs[], workspaceRoot: fspath.Abs): Locations {
  if (repoRoots.length === 0) {
    throw new ValidationError("リポジトリの置き場所を 1 つ以上指定してください");
  }
  if (workspaceRoot.isZero()) {
    throw new ValidationError("ワークスペースの置き場所を指定してください");
  }
  const roots: fspath.Abs[] = [];
  for (const r of repoRoots) {
    if (!roots.some((o) => equalFold(o.toString(), r.toString()))) {
      roots.push(r);
    }
  }
  return { repoRoots: roots, workspaceRoot };
}

// 利用者の設定。
export class Settings {
  readonly locations: Locations;

  constructor(init: { readonly locations: Locations }) {
    this.locations = init.locations;
  }

  // 置き場所が決まっていて、ワークスペースとタスクを作れるかを返す。
  ready(): boolean {
    return this.locations.repoRoots.length > 0 && !this.locations.workspaceRoot.isZero();
  }
}
