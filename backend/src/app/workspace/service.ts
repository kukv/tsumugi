// ワークスペースのサービスが使う境界の型(Go の internal/app/workspace/service.go の interface に当たる)。サービスは写さない。
import type * as fspath from "../../domain/fspath/fspath";
import type * as repo from "../../domain/repo/repo";
import type * as settings from "../../domain/settings/settings";
import type * as workspace from "../../domain/workspace/workspace";

// Dirs はワークスペースのディレクトリの操作。実装は infra/workspacedir に置く。
export interface Dirs {
  // scan は root の下の既存のディレクトリをワークスペースとして返す。
  // 中のリンクのうち、repoRoots のどれかの下を指すものをリポジトリとして入れる。
  scan(root: fspath.Abs, repoRoots: readonly fspath.Abs[], signal?: AbortSignal): Promise<workspace.Workspace[]>;
  // create は root の下に name のディレクトリを作る。すでにあれば ConflictError を投げる。
  create(root: fspath.Abs, name: workspace.Name, signal?: AbortSignal): Promise<fspath.Abs>;
  // removeIfOnlyLinks は dir の中がシンボリックリンクと空の tasks/ だけなら dir を消して true を返す。
  // ほかのファイルがあれば何も消さず false を返す。dir が無ければ true。リンクの行き先は消さない。
  removeIfOnlyLinks(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean>;
}

// RepoScanner は置き場所の下のリポジトリを探す。実装は infra/reposcan に置く。
export interface RepoScanner {
  // scan は roots の下のリポジトリを返す。skip の下には入らない。
  scan(roots: readonly fspath.Abs[], skip: fspath.Abs, signal?: AbortSignal): Promise<repo.Candidate[]>;
}

// SettingsReader は保存した設定を読む。
export interface SettingsReader {
  load(signal?: AbortSignal): Promise<settings.Settings>;
}
