// ワークスペースのユースケースと、それが使う境界の型。
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import type * as repo from "../../domain/repo/repo";
import type * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import type { Repository } from "./repository";

// Dirs はワークスペースのディレクトリの操作。実装は infra/workspacedir に置く。
export interface Dirs {
  // scan は root の下の既存のディレクトリをワークスペースとして返す。
  // 中のリンクのうち、repoRoots のどれかの下を指すものをリポジトリとして入れる。
  scan(root: fspath.Abs, repoRoots: readonly fspath.Abs[], signal?: AbortSignal): Promise<workspace.Workspace[]>;
  // create は root の下に name のディレクトリを作る。すでにあれば ConflictError を投げる。
  create(root: fspath.Abs, name: workspace.Name, signal?: AbortSignal): Promise<fspath.Abs>;
  // removeIfOnlyLinks は dir の中がシンボリックリンクと空の tasks/ と方針ファイルだけなら dir を消して true を返す。
  // ほかのファイルがあれば何も消さず false を返す。dir が無ければ true。リンクの行き先は消さない。
  removeIfOnlyLinks(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean>;
  // ensurePolicy は dir の直下の方針ファイルが無ければ template を書き、そのパスを返す。あれば書かない。
  // dir が無いときと、方針ファイルがふつうのファイルでないときは ConflictError を投げる。
  ensurePolicy(dir: fspath.Abs, template: string, signal?: AbortSignal): Promise<fspath.Abs>;
  // loadPolicy は編集する方針ファイルを読む。無ければ undefined。
  // dir が無いときと、方針ファイルがふつうのファイルでないか UTF-8 でないときは ConflictError を投げる。
  loadPolicy(dir: fspath.Abs, signal?: AbortSignal): Promise<string | undefined>;
  // savePolicy は方針ファイルを text にする。無ければ作る。dir が無いときと、書く権限が無いときは ConflictError を投げる。
  savePolicy(dir: fspath.Abs, text: string, signal?: AbortSignal): Promise<void>;
}

// TaskLister はタスクの一覧。ワークスペースを閉じてよいかの判定に使う。
export interface TaskLister {
  list(signal?: AbortSignal): Promise<task.Task[]>;
  // unreadable は保存データが壊れていて、list に入らないものを返す。
  unreadable(signal?: AbortSignal): Promise<task.Unreadable[]>;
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

// 置き場所が決まる前にワークスペースを作ろうとしたときの理由。
const notReady = "先にリポジトリとワークスペースの置き場所を決めてください";

// Service が使うもの。
export type Deps = {
  readonly repo: Repository;
  readonly dirs: Dirs;
  readonly repos: RepoScanner;
  readonly st: SettingsReader;
  readonly ts: TaskLister;
};

// Service はワークスペースのユースケース。
export class Service {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // 初回だけ、既存のディレクトリをワークスペースとして取り込む。取り込み済みなら何もしない。
  // 置き場所が決まっていなければ何もせず、取り込み済みにもしない(決まったあとの呼び出しで取り込む)。
  async importOnce(signal?: AbortSignal): Promise<void> {
    if (await this.deps.repo.imported(signal)) return;
    const { locations } = await this.deps.st.load(signal);
    if (locations === undefined) return;
    const found = await this.deps.dirs.scan(locations.workspaceRoot, locations.repoRoots, signal);
    // 読めない記録は残すので、同じ名前のものを重ねて足さない
    const broken = await this.deps.repo.unreadable(signal);
    for (const w of found) {
      if (broken.some((u) => u.name === w.name.toString())) continue;
      await this.deps.repo.save(w, signal);
    }
    await this.deps.repo.markImported(signal);
  }

  list(signal?: AbortSignal): Promise<workspace.Workspace[]> {
    return this.deps.repo.list(signal);
  }

  // ワークスペースの置き場所の下にディレクトリを作り、空のワークスペースとして保存する。
  // 置き場所が決まっていないときと、名前がほかのワークスペースとぶつかるときは ConflictError を投げる。
  async create(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace> {
    const { locations } = await this.deps.st.load(signal);
    if (locations === undefined) throw new ConflictError(notReady);
    workspace.requireCreatable(name, await this.deps.repo.list(signal), await this.deps.repo.unreadable(signal));
    const dir = await this.deps.dirs.create(locations.workspaceRoot, name, signal);
    const w = workspace.open(name, dir, []);
    await this.deps.repo.save(w, signal);
    return w;
  }

  // リポジトリの置き場所の下で見つかったリポジトリを返す。ワークスペースの置き場所の下は探さない。
  // 置き場所が決まっていなければ空。
  async repos(signal?: AbortSignal): Promise<repo.Candidate[]> {
    const { locations } = await this.deps.st.load(signal);
    if (locations === undefined) return [];
    return this.deps.repos.scan(locations.repoRoots, locations.workspaceRoot, signal);
  }

  // name のワークスペースを返す。なければ NotFoundError を投げる。
  find(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace> {
    return this.deps.repo.find(name, signal);
  }

  // name のワークスペースの、エージェントに spec の承認を求めるかを切り替えて保存し、保存したワークスペースを返す。
  // なければ NotFoundError を投げる。
  setSpecReview(name: workspace.Name, on: boolean, signal?: AbortSignal): Promise<workspace.Workspace> {
    return this.deps.repo.update(name, (cur) => workspace.withSpecReview(cur, on), signal);
  }

  // name のワークスペースの、サンドボックスを使うかを切り替えて保存し、保存したワークスペースを返す。
  // なければ NotFoundError を投げる。
  setSandbox(name: workspace.Name, on: boolean, signal?: AbortSignal): Promise<workspace.Workspace> {
    return this.deps.repo.update(name, (cur) => workspace.withSandbox(cur, on), signal);
  }

  // name のワークスペースの表示名を title にして保存する。ディレクトリは変えない。
  // なければ NotFoundError、ほかのワークスペースと同じ名前なら ConflictError を投げる。
  async rename(name: workspace.Name, title: workspace.Title, signal?: AbortSignal): Promise<void> {
    await this.deps.repo.update(name, (cur, all) => workspace.rename(cur, title, all), signal);
  }

  async createGroup(name: workspace.Name, title: workspace.GroupTitle, signal?: AbortSignal): Promise<workspace.Group> {
    const group = { id: workspace.newGroupID(), title };
    await this.deps.repo.update(name, (cur) => workspace.addGroup(cur, group), signal);
    return group;
  }

  async renameGroup(
    name: workspace.Name,
    id: workspace.GroupID,
    title: workspace.GroupTitle,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.deps.repo.update(name, (cur) => workspace.renameGroup(cur, id, title), signal);
  }

  // グループを解除する。所属していたタスクの記録はそのまま残す。
  async removeGroup(name: workspace.Name, id: workspace.GroupID, signal?: AbortSignal): Promise<void> {
    await this.deps.repo.update(name, (cur) => workspace.removeGroup(cur, id), signal);
  }

  // name のワークスペースの方針ファイルのパスを返す。ファイルが無ければ雛形(厳しめ)を書く。なければ NotFoundError を投げる。
  async preparePolicy(name: workspace.Name, signal?: AbortSignal): Promise<fspath.Abs> {
    const w = await this.deps.repo.find(name, signal);
    return this.deps.dirs.ensurePolicy(w.dir, workspace.policy.strictTemplate, signal);
  }

  // name のワークスペースの、編集する方針を返す。ファイルが無ければ雛形を返し、書かない。なければ NotFoundError を投げる。
  async policy(name: workspace.Name, signal?: AbortSignal): Promise<workspace.policy.Draft> {
    const w = await this.deps.repo.find(name, signal);
    return workspace.policy.draft(await this.deps.dirs.loadPolicy(w.dir, signal));
  }

  // name のワークスペースの、base から編集した方針 text を保存する。なければ NotFoundError を投げる。
  // 編集のあいだにほかで変更されていれば、書かずに saved を false にして今の方針を返す。
  // 比べてから書くまでのごく短いあいだの変更は防げない。
  async savePolicy(
    name: workspace.Name,
    text: string,
    base: string,
    signal?: AbortSignal,
  ): Promise<{ saved: boolean; current: workspace.policy.Draft }> {
    const w = await this.deps.repo.find(name, signal);
    const file = await this.deps.dirs.loadPolicy(w.dir, signal);
    const next = workspace.policy.rewrite(file, base, text);
    if (next === undefined) return { saved: false, current: workspace.policy.draft(file) };
    await this.deps.dirs.savePolicy(w.dir, next, signal);
    return { saved: true, current: workspace.policy.draft(next) };
  }

  // ワークスペースを閉じる。タスク(読めないものを含む)が残っていれば ConflictError を投げる。
  // removeDir のとき、ディレクトリの中がリンクだけなら消す。ほかのファイルがあれば残し、true(dirKept)を返す。
  // ディレクトリの削除に失敗したときは記録を消さずに投げる(閉じ直せるように)。
  async close(name: workspace.Name, removeDir: boolean, signal?: AbortSignal): Promise<boolean> {
    const w = await this.deps.repo.find(name, signal);
    const ts = await this.deps.ts.list(signal);
    task.requireNoTasksIn(name, ts, await this.deps.ts.unreadable(signal));
    let dirKept = false;
    if (removeDir) {
      const removed = await this.deps.dirs.removeIfOnlyLinks(w.dir, signal);
      dirKept = !removed;
    }
    await this.deps.repo.delete(name, signal);
    return dirKept;
  }
}
