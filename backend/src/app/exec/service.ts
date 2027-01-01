// 利用者が Claude の設定でサンドボックスから外したコマンドを、外で、確認なしに動かす。
// 照らすのは、形(domain/exec) → ふだんのガード → 利用者が外したもの → 利用者が拒否したもの、の順。どれかで断れば動かさない。
import type * as agent from "../../domain/agent/agent";
import { ConflictError, errorText } from "../../domain/errors";
import * as exec from "../../domain/exec/exec";
import type * as fspath from "../../domain/fspath/fspath";
import type { GuardScope } from "../../domain/guard/guard";
import * as task from "../../domain/task/task";
import type { ExecHandlers, ExecInput, Result } from "./tools";

// Tasks はエージェント(リードを含む)からタスクを引く。
export interface Tasks {
  findByAgent(id: agent.ID, signal?: AbortSignal): Promise<task.Task>;
}

// Settings は利用者の Claude の設定。実装は infra/claudesettings。
export interface Settings {
  // file は読むファイルの場所。利用者に伝えるために使う。
  readonly file: string;
  // read は今の設定を読む。ファイルが無ければ、どれも空。読めなければ ConflictError。
  read(signal?: AbortSignal): Promise<exec.Policy>;
}

// Checks は、字面のほかに照らすもの。断るなら理由を返し、確かめられないときも断る。実装は infra/agent/codex。
export interface Checks {
  // guard は、ふだんのシェルに掛けるガードで、作業場所 cwd で動かす command を見る。
  guard(scope: GuardScope, command: string, cwd: fspath.Abs, signal?: AbortSignal): Promise<string | undefined>;
  // rules は、利用者の Codex の rules が禁じるか、確認を求めるかを見る。
  rules(command: string, signal?: AbortSignal): Promise<string | undefined>;
}

// Program は動かしているコマンド。
export interface Program {
  // exitCode は終わっていれば終了コード(シグナルで止まったら -1)、動いていれば undefined。
  exitCode(): number | undefined;
  // output は標準出力と標準エラーを届いた順に並べたものの末尾。isCut は、先頭を捨てたか。
  output(): string;
  isCut(): boolean;
  // settle は終わるか ms が過ぎるまで待つ。
  settle(ms: number): Promise<void>;
  // drain は、終わったコマンドの出力を読み切るまで待つ。
  drain(): Promise<void>;
  // stop は子孫ごと止め、終わるまで待つ。もう終わっていれば何もしない。
  stop(): Promise<void>;
  // kill は子孫ごとすぐに止める。同期で、終わるのを待たない。投げない。
  kill(): void;
}

// Programs はコマンドを、シェルを通さず、入力を空にして動かす。起動できなければ投げる。実装は infra/launch。
export interface Programs {
  start(args: readonly string[], cwd: fspath.Abs): Program;
}

export type Deps = {
  readonly tasks: Tasks;
  readonly settings: Settings;
  readonly checks: Checks;
  readonly programs: Programs;
  // 1 つのコマンドを動かす上限(ミリ秒)。
  readonly limitMs: number;
};

type Entry = { readonly task: task.ID; readonly dir: fspath.Abs; readonly program: Program };

export class Service implements ExecHandlers {
  private readonly deps: Deps;
  private readonly entries = new Set<Entry>(); // 動いているもの
  private closing = false; // stopAll のあと。動かさない

  constructor(deps: Deps) {
    this.deps = deps;
  }

  // exec は command を動かし、終わるまで待つ。上限を過ぎたら止めて、そこまでの出力を返す。取り消されたら、止めてから signal.reason を投げる。
  async exec(caller: agent.ID, input: ExecInput, scope: GuardScope, signal?: AbortSignal): Promise<Result> {
    const { command } = input;
    const t = await this.deps.tasks.findByAgent(caller, signal);
    const dir = task.execDir(t, caller, input.worktree);
    await this.requireAllowed(command, scope, dir, signal);
    if (signal?.aborted) throw signal.reason;
    if (this.closing) throw new ConflictError("アプリを終了しています");
    // ここから entries に入れるまで待たない(止める側が見落とさないように)
    const program = this.deps.programs.start(command.args, dir);
    const entry: Entry = { task: t.id, dir, program };
    this.entries.add(entry);
    const onAbort = () => void stop(entry);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await program.settle(this.deps.limitMs);
      const isLate = program.exitCode() === undefined;
      if (isLate) await program.stop();
      await program.drain();
      if (signal?.aborted) throw signal.reason;
      return { exitCode: isLate ? undefined : program.exitCode(), output: program.output(), isCut: program.isCut() };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.entries.delete(entry);
    }
  }

  // stopTask は id のタスクで動いているものを全部止める(タスクを閉じるときに worktree を消せるように)。
  async stopTask(id: task.ID): Promise<void> {
    await Promise.all(this.running((e) => e.task.equals(id)).map((e) => e.program.stop()));
  }

  // stopWorktree は worktree で動いているものを全部止める。
  async stopWorktree(worktree: fspath.Abs): Promise<void> {
    await Promise.all(this.running((e) => e.dir.equals(worktree)).map((e) => e.program.stop()));
  }

  isRunning(worktree: fspath.Abs): boolean {
    return this.running((e) => e.dir.equals(worktree)).length > 0;
  }

  // stopAll はアプリを終えるときに全部止める。止められなかったものはログに残すだけで、reject しない。
  async stopAll(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.entries].map(stop));
  }

  // killAll は片づけが上限に当たったときに、全部をすぐに止める。
  killAll(): void {
    this.closing = true;
    for (const e of this.entries) e.program.kill();
  }

  private running(match: (e: Entry) => boolean): Entry[] {
    return [...this.entries].filter(match);
  }

  private async requireAllowed(
    command: exec.Command,
    scope: GuardScope,
    dir: fspath.Abs,
    signal?: AbortSignal,
  ): Promise<void> {
    const { checks, settings } = this.deps;
    for (const form of command.forms()) {
      const reason = await checks.guard(scope, form, dir, signal);
      if (reason !== undefined) throw new ConflictError(reason);
    }
    const policy = await settings.read(signal);
    if (!exec.isExcluded(policy, command)) {
      const name = command.args[0] ?? "";
      throw new ConflictError(
        `\`${command.toString()}\` はサンドボックスの外で実行できません。利用者の Claude の設定（${settings.file}）の sandbox.excludedCommands に当たるものがありません。要るなら、利用者に追加を頼んでください（例: "${name} *"）。設定を自分で書き換えないでください`,
      );
    }
    if (exec.isRefused(policy, command)) {
      throw new ConflictError(
        `\`${command.toString()}\` は、利用者の Claude の設定で、拒否か確認の対象になっているコマンドです。利用者に頼んでください`,
      );
    }
    const reason = await checks.rules(command.toString(), signal);
    if (reason !== undefined) throw new ConflictError(reason);
  }
}

// stop は e を止める。待つ側がいないところから呼ぶので投げず、止められなければログに残す(引数には秘密が混ざりうるので載せない)。
async function stop(e: Entry): Promise<void> {
  try {
    await e.program.stop();
  } catch (err) {
    console.error("サンドボックスの外のコマンドを止められません", { dir: e.dir.toString(), err: errorText(err) });
  }
}
