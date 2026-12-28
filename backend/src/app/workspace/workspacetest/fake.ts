// app/workspace のテスト用のインメモリのフェイク。
// テストを持たない補助。テストのファイルからだけ import する。
import { NotFoundError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import type * as repo from "../../../domain/repo/repo";
import * as settings from "../../../domain/settings/settings";
import type * as task from "../../../domain/task/task";
import * as policy from "../../../domain/workspace/policy";
import type * as workspace from "../../../domain/workspace/workspace";
import type { Repository as WorkspaceRepository } from "../repository";
import type {
  Dirs as WorkspaceDirs,
  RepoScanner as WorkspaceRepoScanner,
  SettingsReader,
  TaskLister,
} from "../service";

// Repository は workspace の Repository のインメモリ実装。
export class Repository implements WorkspaceRepository {
  items: workspace.Workspace[];
  importedFlag = false;
  broken: workspace.Unreadable[] = []; // unreadable の結果

  constructor(init: { items?: workspace.Workspace[] } = {}) {
    this.items = init.items ?? [];
  }

  async list(): Promise<workspace.Workspace[]> {
    return [...this.items];
  }

  async unreadable(): Promise<workspace.Unreadable[]> {
    return this.broken;
  }

  async find(name: workspace.Name): Promise<workspace.Workspace> {
    const w = this.items.find((it) => it.name.equals(name));
    if (w === undefined) throw new NotFoundError(`workspace ${name.toString()}`);
    return w;
  }

  async save(w: workspace.Workspace): Promise<void> {
    const i = this.items.findIndex((it) => it.name.equals(w.name));
    if (i >= 0) {
      this.items[i] = w;
      return;
    }
    this.items.push(w);
  }

  async update(
    name: workspace.Name,
    fn: (cur: workspace.Workspace, all: readonly workspace.Workspace[]) => workspace.Workspace,
  ): Promise<workspace.Workspace> {
    const next = fn(await this.find(name), this.items);
    await this.save(next);
    return next;
  }

  async delete(name: workspace.Name): Promise<void> {
    const i = this.items.findIndex((it) => it.name.equals(name));
    if (i < 0) throw new NotFoundError(`workspace ${name.toString()}`);
    this.items.splice(i, 1);
  }

  async imported(): Promise<boolean> {
    return this.importedFlag;
  }

  async markImported(): Promise<void> {
    this.importedFlag = true;
  }
}

// Dirs は workspace の Dirs のフェイク。
export class Dirs implements WorkspaceDirs {
  found: workspace.Workspace[];
  createErr: unknown;
  scanCalls = 0;
  readonly scanRoots: fspath.Abs[] = []; // scan に渡された root
  readonly scanRepos: (readonly fspath.Abs[])[] = []; // scan に渡された repoRoots
  readonly createCalls: workspace.Name[] = [];
  readonly createRoots: fspath.Abs[] = []; // create に渡された root

  // onlyLinks は removeIfOnlyLinks が返す値(true なら消せた)。
  onlyLinks: boolean;
  removeErr: unknown;
  removeCalls = 0;
  readonly removedDirs: fspath.Abs[] = [];

  // policies は方針ファイルのパスと中身(ensurePolicy が書いたものと、テストが先に置いたもの)。
  readonly policies = new Map<string, string>();

  constructor(init: { found?: workspace.Workspace[]; createErr?: unknown; onlyLinks?: boolean } = {}) {
    this.found = init.found ?? [];
    this.createErr = init.createErr;
    this.onlyLinks = init.onlyLinks ?? false;
  }

  async scan(root: fspath.Abs, repoRoots: readonly fspath.Abs[]): Promise<workspace.Workspace[]> {
    this.scanCalls++;
    this.scanRoots.push(root);
    this.scanRepos.push(repoRoots);
    return this.found;
  }

  // create は root の下の name のパスを返す。
  async create(root: fspath.Abs, name: workspace.Name): Promise<fspath.Abs> {
    this.createCalls.push(name);
    this.createRoots.push(root);
    if (this.createErr !== undefined) throw this.createErr;
    return root.join(name.toString());
  }

  async removeIfOnlyLinks(dir: fspath.Abs): Promise<boolean> {
    this.removeCalls++;
    if (this.removeErr !== undefined) throw this.removeErr;
    if (this.onlyLinks) this.removedDirs.push(dir);
    return this.onlyLinks;
  }

  // ensurePolicy は dir の下の方針ファイルが無ければ template を入れ、そのパスを返す。
  async ensurePolicy(dir: fspath.Abs, template: string): Promise<fspath.Abs> {
    const p = dir.join(policy.fileName);
    if (!this.policies.has(p.toString())) this.policies.set(p.toString(), template);
    return p;
  }

  async loadPolicy(dir: fspath.Abs): Promise<string | undefined> {
    const value = this.policies.get(dir.join(policy.fileName).toString());
    return value;
  }

  async savePolicy(dir: fspath.Abs, text: string): Promise<void> {
    this.policies.set(dir.join(policy.fileName).toString(), text);
  }
}

// Tasks は TaskLister のフェイク。
export class Tasks implements TaskLister {
  items: task.Task[];
  broken: task.Unreadable[] = []; // unreadable の結果

  constructor(init: { items?: task.Task[] } = {}) {
    this.items = init.items ?? [];
  }

  async list(): Promise<task.Task[]> {
    return [...this.items];
  }

  async unreadable(): Promise<task.Unreadable[]> {
    return this.broken;
  }
}

// RepoScanner は workspace の RepoScanner のフェイク。
export class RepoScanner implements WorkspaceRepoScanner {
  candidates: repo.Candidate[];
  calls = 0;
  roots: readonly fspath.Abs[] = []; // 最後の scan に渡された roots
  skip: fspath.Abs = fspath.zeroAbs; // 最後の scan に渡された skip

  constructor(init: { candidates?: repo.Candidate[] } = {}) {
    this.candidates = init.candidates ?? [];
  }

  async scan(roots: readonly fspath.Abs[], skip: fspath.Abs): Promise<repo.Candidate[]> {
    this.calls++;
    this.roots = roots;
    this.skip = skip;
    return [...this.candidates];
  }
}

// Settings は SettingsReader のフェイク。
export class Settings implements SettingsReader {
  value: settings.Settings;
  err: unknown; // load が投げるエラー

  constructor(init: { value?: settings.Settings; err?: unknown } = {}) {
    this.value = init.value ?? new settings.Settings({ locations: undefined });
    this.err = init.err;
  }

  async load(): Promise<settings.Settings> {
    if (this.err !== undefined) throw this.err;
    return this.value;
  }
}
