// アプリの状態(state.json)を持つ Store。
// JSON の形は非公開のスキーマ(xxxRow)に閉じ込め、読むときに検証してドメインの型へ戻す。
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { z } from "zod";
import { errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { AppliedRepository } from "./applied";
import { CommandsRepository } from "./commands";
import { ContextsRepository } from "./contexts";
import { code, dirPerm, type FileOps, nodeFileOps, replaceFile, wrap } from "./files";
import { LaunchesRepository } from "./launches";
import { ModelsRepository } from "./models";
import { OutboxRepository } from "./outbox";
import { RemoteRepository } from "./remote";
import * as schema from "./schema";
import { settingsRow, SettingsRepository } from "./settings";
import { taskEntries, TaskRepository } from "./task";
import { eventRow, TimelineRepository } from "./timeline";
import { workspaceEntries, WorkspaceRepository } from "./workspace";

// stateVersion は今の state.json の版。2 からリポジトリを本体の絶対パスで持つ。
// TS 版は 2 から始め、前の版(1)からの移行は持たない。
export const stateVersion = 2;

// state.json の最上位。
const stateRow = schema.row({
  version: schema.integer,
  imported: schema.flag,
  settings: settingsRow,
  workspaces: workspaceEntries,
  tasks: taskEntries,
  // エージェント ID ごとの、まだ流していないメッセージ(古い順)。
  outbox: z
    .record(z.string(), schema.list(eventRow))
    .nullish()
    .transform((v) => new Map(Object.entries(v ?? {}))),
});
type StateRow = z.infer<typeof stateRow>;

function emptyState(): StateRow {
  return schema.parse(stateRow, { version: stateVersion });
}

// Store は state.json と events/ と commands.json と models.json と applied.json と contexts/ と remote.json と launches.json を持つ。読み書きは 1 本の Promise の列で直列にする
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

  launches(): LaunchesRepository {
    return new LaunchesRepository(this);
  }

  remote(): RemoteRepository {
    return new RemoteRepository(this);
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
    await replaceFile(
      this.io,
      this.statePath().toString(),
      JSON.stringify(
        {
          ...st,
          workspaces: schema.toJSON(st.workspaces),
          tasks: schema.toJSON(st.tasks),
          outbox: schema.sorted(st.outbox),
        },
        null,
        2,
      ),
      "state.json",
    );
  }
}

// open は dir の state.json を読む。なければ空の状態で始める(保存は最初の保存まで行わない)。
// 読めないか壊れていれば state.json.broken-<UTC の時刻> に退避して空の状態で始め、利用者に見せる warning を返す
// (Finder から開いた .app はエラーで止まると何も出さずに終わるため)。
// タスクかワークスペースの 1 件だけが読めないときは退避せず、その行を元のまま持って、残りで始める(unreadable で引ける)。
// 前の版(version が 2 より小さい)の state.json は移行せず、そのまま残して投げる(黙って空の状態で始めない)。
export function open(dir: fspath.Abs, io: FileOps = nodeFileOps): { store: Store; warning: string } {
  try {
    mkdirSync(dir.toString(), { recursive: true, mode: dirPerm });
  } catch (e) {
    throw wrap("状態の置き場を作れません", e);
  }
  const path = dir.join("state.json").toString();
  let state: StateRow | undefined;
  try {
    state = readState(path);
  } catch (e) {
    const aside = `${path}.broken-${stamp(new Date())}`;
    try {
      renameSync(path, aside);
    } catch (re) {
      throw new Error(`${errorText(e)}(退避もできません: ${errorText(re)})`, { cause: e });
    }
    return {
      store: new Store(dir, io, emptyState()),
      warning: `保存していた状態を読めなかったため、${aside} に退避して空の状態で起動しました`,
    };
  }
  if (state === undefined) {
    return { store: new Store(dir, io, emptyState()), warning: "" };
  }
  if (state.version < stateVersion) {
    throw new Error(
      `${path} は前の版(${state.version})の形なので読めません。この版は ${stateVersion} の形だけを読み、前の版からの移行はしません`,
    );
  }
  return { store: new Store(dir, io, state), warning: "" };
}

// readState は state.json を読む。無ければ undefined。読めないか JSON の形が違えば投げる。
function readState(path: string): StateRow | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (code(e) === "ENOENT") return undefined;
    throw wrap("state.json を読めません", e);
  }
  try {
    return schema.parse(stateRow, JSON.parse(text));
  } catch (e) {
    throw wrap("state.json を読めません", e);
  }
}

// UTC の時刻を 20261225T010203Z の形にする。
function stamp(t: Date): string {
  return `${t.toISOString().slice(0, 19).replaceAll("-", "").replaceAll(":", "")}Z`;
}
