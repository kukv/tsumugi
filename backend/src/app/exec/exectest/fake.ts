// app/exec のテスト用のフェイク。テストのファイルからだけ import する。
import type * as exec from "../../../domain/exec/exec";
import type * as fspath from "../../../domain/fspath/fspath";
import type { GuardScope } from "../../../domain/guard/guard";
import type {
  Checks as ExecChecks,
  Program as ExecProgram,
  Programs as ExecPrograms,
  Settings as ExecSettings,
} from "../service";

export class Settings implements ExecSettings {
  readonly file = "/home/.claude/settings.json";
  policy: exec.Policy = { excluded: [], refused: [] };
  err: unknown;

  async read(): Promise<exec.Policy> {
    if (this.err !== undefined) throw this.err;
    return this.policy;
  }
}

// Checks は照らしたものを seen に積む。denied に入れた文字列を、その理由で断る。
export class Checks implements ExecChecks {
  readonly seen: string[] = [];
  readonly denied = new Map<string, string>();

  async guard(_scope: GuardScope, command: string, cwd: fspath.Abs): Promise<string | undefined> {
    this.seen.push(`guard ${cwd.toString()} ${command}`);
    return this.denied.get(`guard ${command}`);
  }

  async rules(command: string): Promise<string | undefined> {
    this.seen.push(`rules ${command}`);
    return this.denied.get(`rules ${command}`);
  }
}

// Program は finish か stop で終わる。上限は、isLate なら待たずに過ぎる。
export class Program implements ExecProgram {
  readonly args: readonly string[];
  readonly cwd: string;
  code: number | undefined;
  text = "";
  isLate = false;
  stops = 0;
  killed = false;
  readonly #end = Promise.withResolvers<void>();

  constructor(args: readonly string[], cwd: string) {
    this.args = args;
    this.cwd = cwd;
  }

  finish(code: number): void {
    this.code ??= code;
    this.#end.resolve();
  }

  exitCode(): number | undefined {
    return this.code;
  }
  output(): string {
    return this.text;
  }
  isCut(): boolean {
    return false;
  }
  async settle(): Promise<void> {
    if (!this.isLate) await this.#end.promise;
  }
  async drain(): Promise<void> {
    await this.#end.promise;
  }
  async stop(): Promise<void> {
    this.stops++;
    this.finish(-1);
  }
  kill(): void {
    this.killed = true;
  }
}

// Programs は動かしたものを started に積み、onStart に渡す。
export class Programs implements ExecPrograms {
  readonly started: Program[] = [];
  onStart: (p: Program) => void = (p) => p.finish(0);

  start(args: readonly string[], cwd: fspath.Abs): Program {
    const p = new Program(args, cwd.toString());
    this.started.push(p);
    this.onStart(p);
    return p;
  }
}
