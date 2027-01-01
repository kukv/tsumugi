// 利用者が動作を確かめるために、worktree のアプリをサンドボックスの外で起動する。
// サンドボックスを抜ける唯一の道具なので、Claude の許可の設定によらず、許可していないコマンドは必ず利用者に確かめる。
import type * as agent from "../../domain/agent/agent";
import { ConflictError, errorText, NotFoundError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as launch from "../../domain/launch/launch";
import * as task from "../../domain/task/task";
import { Serial } from "../internal/serial";
import type { Ask } from "../session/cli";
import type { LaunchHandlers, LaunchInput, Launched } from "./tools";

// Tasks はエージェント(リードを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Approvals は利用者が許可したコマンドの保存。実装は infra/filestore。
export interface Approvals {
  list(signal?: AbortSignal): Promise<readonly launch.Approval[]>;
  add(a: launch.Approval): Promise<void>;
}

// Program は起動したプロセス。
export interface Program {
  // exitCode は終わっていれば終了コード(シグナルで止まったら -1)、動いていれば undefined。
  exitCode(): number | undefined;
  // output は標準出力と標準エラーを届いた順に並べたものの末尾。
  output(): string;
  // settle は終わるか ms が過ぎるまで待つ。
  settle(ms: number): Promise<void>;
  // stop は子孫ごと止め、終わるまで待つ。もう終わっていれば何もしない。
  stop(): Promise<void>;
  // kill は子孫ごとすぐに止める。同期で、終わるのを待たない。投げない。
  kill(): void;
}

// Programs はプロセスを起動する。起動できなければ投げる。実装は infra/launch。
export interface Programs {
  start(args: readonly string[], cwd: fspath.Abs): Promise<Program>;
}

export type Deps = {
  readonly tasks: Tasks;
  readonly approvals: Approvals;
  readonly programs: Programs;
};

type Entry = { readonly task: task.ID; readonly launch: launch.Launch; readonly program: Program };

// 起動してから返事をするまでに待つ上限。すぐ落ちたことを、起動した返事の中で伝えるため。
const settleMs = 3000;

export class Service implements LaunchHandlers {
  private readonly deps: Deps;
  // 起動と停止を直列にする。同じものを 2 つ起動したり、止めたタスクで起動したりしないため。
  private readonly mu = new Serial();
  private entries: readonly Entry[] = []; // 終わったものも、起動し直すかタスクを閉じるまで残す(出力を読めるように)
  private next = 1;
  private closing = false; // stopAll のあと。起動しない

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // launch は caller のタスクの worktree でコマンドを起動する。許可していないコマンドなら ask で利用者に確かめ、許可を保存してから起動する。
  // 同じ worktree の同じコマンドが動いていれば、止めてから起動し直す。
  async launch(caller: agent.ID, input: LaunchInput, ask: Ask, signal?: AbortSignal): Promise<Launched> {
    const { command } = input;
    const target = task.launchTarget(await this.deps.tasks.findByAgent(caller, signal), caller, input.worktree);
    const want = { repo: target.repo, command };
    if (!launch.isApproved(await this.deps.approvals.list(signal), want)) {
      const allowed = await ask({ command: command.toString(), worktree: target.name }, signal);
      if (!allowed) throw new ConflictError("利用者の許可が得られなかったので、起動していません");
      await this.deps.approvals.add(want);
    }
    const e = await this.mu.run(async () => {
      if (signal?.aborted) throw signal.reason;
      if (this.closing) throw new ConflictError("アプリを終了しています");
      // 確かめているあいだにタスクが閉じられていれば、ここで投げる
      const t = await this.deps.tasks.findByAgent(caller, signal);
      t.requireActive();
      for (const old of this.entries.filter((x) => launch.isSame(x.launch, target.dir, command))) {
        await old.program.stop();
        this.entries = this.entries.filter((x) => x !== old);
      }
      const program = await this.deps.programs.start(command.args, target.dir);
      const id = String(this.next++);
      const entry: Entry = {
        task: t.id,
        launch: { id, worktree: target.dir, name: target.name, command },
        program,
      };
      this.entries = [...this.entries, entry];
      return entry;
    });
    await e.program.settle(settleMs);
    return launched(e);
  }

  // list は caller が起動できる worktree で起動したものを、起動した順に返す。
  async list(caller: agent.ID, signal?: AbortSignal): Promise<Launched[]> {
    return (await this.visible(caller, signal)).map(launched);
  }

  // stop は番号の起動を止め、終わるまで待つ。
  async stop(caller: agent.ID, id: string, signal?: AbortSignal): Promise<Launched> {
    const e = (await this.visible(caller, signal)).find((x) => x.launch.id === id);
    if (e === undefined) throw new NotFoundError(`起動 ${id} はありません`);
    await this.mu.run(() => e.program.stop());
    return launched(e);
  }

  // stopTask は id のタスクで起動したものを全部止めて忘れる(タスクを閉じるときに worktree を消せるように)。
  stopTask(id: task.ID): Promise<void> {
    return this.forget((e) => e.task.equals(id));
  }

  // forget は match するものを止め、終わるまで待って忘れる。
  private forget(match: (e: Entry) => boolean): Promise<void> {
    return this.mu.run(async () => {
      const gone = this.entries.filter(match);
      await Promise.all(gone.map((e) => e.program.stop()));
      this.entries = this.entries.filter((e) => !gone.includes(e));
    });
  }

  // stopWorktree は worktree で起動したものを全部止めて忘れる(エージェントを消すときに worktree を消せるように)。
  stopWorktree(worktree: fspath.Abs): Promise<void> {
    return this.forget((e) => e.launch.worktree.equals(worktree));
  }

  // isRunning は worktree で起動したものが、いま動いているかを返す。
  isRunning(worktree: fspath.Abs): boolean {
    return this.entries.some((e) => e.launch.worktree.equals(worktree) && e.program.exitCode() === undefined);
  }

  // stopAll はアプリを終えるときに全部止める。止められなかったものはログに残すだけで、reject しない。
  stopAll(): Promise<void> {
    this.closing = true;
    return this.mu.run(async () => {
      await Promise.all(
        this.entries.map((e) =>
          e.program.stop().catch((err: unknown) =>
            console.error("起動したアプリを止められません", {
              command: e.launch.command.toString(),
              err: errorText(err),
            }),
          ),
        ),
      );
    });
  }

  // killAll は片づけが上限に当たったときに、全部をすぐに止める。mu が詰まっている前提なので取らない(Serial の決まりの例外)。
  killAll(): void {
    this.closing = true;
    for (const e of this.entries) e.program.kill();
  }

  private async visible(caller: agent.ID, signal?: AbortSignal): Promise<Entry[]> {
    const t = await this.deps.tasks.findByAgent(caller, signal);
    const dirs = task.launchTargets(t, caller).map((w) => w.dir);
    return this.entries.filter((e) => e.task.equals(t.id) && dirs.some((d) => d.equals(e.launch.worktree)));
  }
}

function launched(e: Entry): Launched {
  return { launch: e.launch, exitCode: e.program.exitCode(), output: e.program.output() };
}
