// アプリの状態(state.json)を持つ Store。
// JSON の形は非公開の xxxRow に閉じ込め、読むときに検証してドメインの型へ戻す。
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import type * as fspath from "../../domain/fspath/fspath";
import type { Maybe } from "../../domain/maybe";
import { compare } from "../../domain/strings";
import { message } from "../proc/proc";
import { AppliedRepository } from "./applied";
import { CommandsRepository } from "./commands";
import { ContextsRepository } from "./contexts";
import * as decode from "./decode";
import { ModelsRepository } from "./models";
import { OutboxRepository } from "./outbox";
import { decodeSettingsRow, encodeSettingsRow, type SettingsRow, SettingsRepository } from "./settings";
import { decodeTaskRow, encodeTaskRow, type TaskRow, TaskRepository } from "./task";
import { decodeEventRow, encodeEventRow, type EventRow, TimelineRepository } from "./timeline";
import { decodeWorkspaceRow, encodeWorkspaceRow, type WorkspaceRow, WorkspaceRepository } from "./workspace";

export const dirPerm = 0o750;
export const filePerm = 0o600;

// stateVersion は今の state.json の版。2 からリポジトリを本体の絶対パスで持つ。
// TS 版は 2 から始め、前の版(1)からの移行は持たない。
export const stateVersion = 2;

// stateRow は state.json の最上位。
export type StateRow = {
  version: number;
  imported: boolean;
  settings: SettingsRow;
  workspaces: WorkspaceRow[];
  tasks: TaskRow[];
  // outbox はエージェント ID ごとの、まだ流していないメッセージ(古い順)。
  outbox: Map<string, EventRow[]>;
};

function emptyState(): StateRow {
  return {
    version: stateVersion,
    imported: false,
    settings: { repoRoots: [], workspaceRoot: "" },
    workspaces: [],
    tasks: [],
    outbox: new Map(),
  };
}

// FileOps は state.json・commands.json・models.json・applied.json・contexts/ を書くファイルの操作。テストで、一時ファイルを書いたあとの失敗を起こすために差し替える。
export type FileOps = {
  readonly writeFile: (path: string, data: string, mode: number) => Promise<void>;
  readonly rename: (from: string, to: string) => Promise<void>;
};

const nodeFileOps: FileOps = {
  writeFile: (path, data, mode) => writeFile(path, data, { mode }),
  rename: (from, to) => rename(from, to),
};

// Store は state.json と events/ と commands.json と models.json と applied.json と contexts/ を持つ。読み書きは 1 本の Promise の列で直列にする
// (async のメソッドは await のところで入れ替わるので、読んでから書くまでを他の更新と取り合わない)。
// open で作る。
export class Store {
  readonly dir: fspath.Abs;
  readonly io: FileOps;
  private state: StateRow;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(dir: fspath.Abs, io: FileOps, state: StateRow) {
    this.dir = dir;
    this.io = io;
    this.state = state;
  }

  workspaces(): WorkspaceRepository {
    return new WorkspaceRepository(this);
  }
  tasks(): TaskRepository {
    return new TaskRepository(this);
  }
  settings(): SettingsRepository {
    return new SettingsRepository(this);
  }
  timeline(): TimelineRepository {
    return new TimelineRepository(this);
  }
  outbox(): OutboxRepository {
    return new OutboxRepository(this);
  }
  commands(): CommandsRepository {
    return new CommandsRepository(this);
  }
  models(): ModelsRepository {
    return new ModelsRepository(this);
  }
  applied(): AppliedRepository {
    return new AppliedRepository(this);
  }
  contexts(): ContextsRepository {
    return new ContextsRepository(this);
  }

  statePath(): fspath.Abs {
    return this.dir.join("state.json");
  }

  // 以下はパッケージの中(各 Repository)だけで使う。

  // locked は前の読み書きが終わってから fn を流す。fn が投げても列は止まらない。
  locked<T>(fn: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => {});
    return result;
  }

  // update は状態の写しに fn を当て、保存に成功したときだけ反映する。fn が投げたら何も書かずにそのエラーを投げる。
  update(fn: (st: StateRow) => void): Promise<void> {
    return this.locked(async () => {
      const next = structuredClone(this.state);
      fn(next);
      await this.write(next);
      this.state = next;
    });
  }

  // view は状態を読む fn を、ほかの読み書きと重ならないように呼ぶ。
  view<T>(fn: (st: StateRow) => T): Promise<T> {
    return this.locked(() => fn(this.state));
  }

  // write は一時ファイルに書いてから rename で置き換える。
  private async write(st: StateRow): Promise<void> {
    await replaceFile(this.io, this.statePath().toString(), JSON.stringify(encodeState(st), null, 2), "state.json");
  }
}

// replaceFile は data を path + ".tmp" に書いてから rename で path を置き換える。
// 途中で落ちても path は前の中身のまま残る。rename に失敗したら一時ファイルを消す。
export async function replaceFile(io: FileOps, path: string, data: string, name: string): Promise<void> {
  const tmp = `${path}.tmp`;
  try {
    await io.writeFile(tmp, data, filePerm);
  } catch (e) {
    throw wrap(`${name} を書けません`, e);
  }
  try {
    await io.rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw wrap(`${name} を置き換えられません`, e);
  }
}

// open は dir の state.json を読む。なければ空の状態で始める(保存は最初の保存まで行わない)。
// 読めないか壊れていれば state.json.broken-<UTC の時刻> に退避して空の状態で始め、利用者に見せる warning を返す
// (Finder から開いた .app はエラーで止まると何も出さずに終わるため)。
// 前の版(version が 2 より小さい)の state.json は移行せず、そのまま残して投げる(黙って空の状態で始めない)。
export function open(dir: fspath.Abs, io: FileOps = nodeFileOps): { store: Store; warning: string } {
  try {
    mkdirSync(dir.toString(), { recursive: true, mode: dirPerm });
  } catch (e) {
    throw wrap("状態の置き場を作れません", e);
  }
  const path = dir.join("state.json").toString();
  let state: Maybe<StateRow>;
  try {
    state = readState(path);
  } catch (e) {
    const aside = `${path}.broken-${stamp(new Date())}`;
    try {
      renameSync(path, aside);
    } catch (re) {
      throw new Error(`${message(e)}(退避もできません: ${message(re)})`, { cause: e });
    }
    return {
      store: new Store(dir, io, emptyState()),
      warning: `保存していた状態を読めなかったため、${aside} に退避して空の状態で起動しました`,
    };
  }
  if (!state.ok) {
    return { store: new Store(dir, io, emptyState()), warning: "" };
  }
  if (state.value.version < stateVersion) {
    throw new Error(
      `${path} は前の版(${state.value.version})の形なので読めません。この版は ${stateVersion} の形だけを読み、前の版からの移行はしません`,
    );
  }
  return { store: new Store(dir, io, state.value), warning: "" };
}

// readState は state.json を読む。無ければ ok が false。読めないか JSON の形が違えば投げる。
function readState(path: string): Maybe<StateRow> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (code(e) === "ENOENT") return { ok: false };
    throw wrap("state.json を読めません", e);
  }
  try {
    return { ok: true, value: decodeState(decode.parseJSON(text)) };
  } catch (e) {
    throw wrap("state.json を読めません", e);
  }
}

function decodeState(v: unknown): StateRow {
  const o = decode.object(v, "stateRow");
  const outbox = new Map<string, EventRow[]>();
  const raw = decode.object(decode.field(o, "outbox"), "stateRow.outbox");
  for (const [id, rows] of Object.entries(raw)) {
    outbox.set(id, decode.array(rows, "stateRow.outbox", decodeEventRow));
  }
  return {
    version: decode.int(o, "version", "stateRow"),
    imported: decode.bool(o, "imported", "stateRow"),
    settings: decodeSettingsRow(decode.field(o, "settings")),
    workspaces: decode.list(o, "workspaces", "stateRow", decodeWorkspaceRow),
    tasks: decode.list(o, "tasks", "stateRow", decodeTaskRow),
    outbox,
  };
}

// encodeState は前の版から引き継いだ項目の順の JSON にする。outbox は空なら書かない(omitempty)。
function encodeState(st: StateRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    version: st.version,
    imported: st.imported,
    settings: encodeSettingsRow(st.settings),
    workspaces: st.workspaces.map(encodeWorkspaceRow),
    tasks: st.tasks.map(encodeTaskRow),
  };
  if (st.outbox.size > 0) {
    // キーの順に並べる
    const keys = [...st.outbox.keys()].sort(compare);
    out["outbox"] = Object.fromEntries(keys.map((k) => [k, (st.outbox.get(k) ?? []).map(encodeEventRow)]));
  }
  return out;
}

// UTC の時刻を 20261225T010203Z の形にする。
function stamp(t: Date): string {
  return `${t.toISOString().slice(0, 19).replaceAll("-", "").replaceAll(":", "")}Z`;
}

export function code(e: unknown): unknown {
  return (e as { code?: unknown } | undefined)?.code;
}

// 素の Error に前置きを付け、元のエラーを cause で持つ。
export function wrap(prefix: string, e: unknown): Error {
  return new Error(`${prefix}: ${message(e)}`, { cause: e });
}
