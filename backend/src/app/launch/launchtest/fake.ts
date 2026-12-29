// app/launch のテスト用のフェイク。テストのファイルからだけ import する。
import type * as fspath from "../../../domain/fspath/fspath";
import * as launch from "../../../domain/launch/launch";
import type { Approvals as LaunchApprovals, Program as LaunchProgram, Programs as LaunchPrograms } from "../service";

export class Approvals implements LaunchApprovals {
  items: launch.Approval[] = [];

  async list(): Promise<readonly launch.Approval[]> {
    return [...this.items];
  }

  async add(a: launch.Approval): Promise<void> {
    this.items.push(a);
  }
}

export class Program implements LaunchProgram {
  readonly args: readonly string[];
  readonly cwd: string;
  code: number | undefined;
  text = "";
  killed = false;

  constructor(args: readonly string[], cwd: string) {
    this.args = args;
    this.cwd = cwd;
  }

  exitCode(): number | undefined {
    return this.code;
  }
  output(): string {
    return this.text;
  }
  async settle(): Promise<void> {}
  async stop(): Promise<void> {
    this.code ??= -1;
  }
  kill(): void {
    this.killed = true;
  }
}

// Programs は起動したものを started に積む。err があれば投げる。
export class Programs implements LaunchPrograms {
  readonly started: Program[] = [];
  err: unknown;

  async start(args: readonly string[], cwd: fspath.Abs): Promise<Program> {
    if (this.err !== undefined) throw this.err;
    const p = new Program(args, cwd.toString());
    this.started.push(p);
    return p;
  }
}
