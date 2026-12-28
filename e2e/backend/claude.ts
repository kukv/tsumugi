// E2E の偽の claude。受け取った文をそのまま返す。
// 文に「許可」があるときだけ、先に許可を求め、答えを待ってから結果を返す。
import type { Adapter, Process, StartOptions } from "../../backend/src/app/session/cli";
import type * as timeline from "../../backend/src/domain/timeline/timeline";

export const fakeClaude: Adapter = {
  prepare: async (opts) => opts,
  start: async (opts) => new FakeProcess(opts),
  catalog: async () => undefined,
  planUsage: async () => undefined,
};

class FakeProcess implements Process {
  // 続きから起動されたら、本物と同じく同じセッションを名乗る
  private readonly sessionID: string;
  private readonly queue: timeline.Event[] = [];
  private wake = () => {};
  private started = false;
  private asking = ""; // 答えを待っている許可の ID。待っていなければ空
  private closed = false;

  constructor(opts: StartOptions) {
    this.sessionID = opts.resume?.toString() ?? crypto.randomUUID();
  }

  async *events(): AsyncGenerator<timeline.Event> {
    for (;;) {
      const ev = this.queue.shift();
      if (ev !== undefined) yield ev;
      else if (this.closed) return;
      else
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
    }
  }

  async sendUser(text: string): Promise<void> {
    if (!this.started) this.emit({ kind: "session", sessionID: this.sessionID, at: new Date() });
    this.started = true;
    if (text.includes("許可")) {
      this.asking = crypto.randomUUID();
      this.emit({
        kind: "permission_request",
        at: new Date(),
        requestID: this.asking,
        toolName: "Bash",
        input: { command: "echo こんにちは" },
      });
    } else {
      this.reply(`受け取りました: ${text}`);
    }
  }

  async respondPermission(_requestID: string, allow: boolean): Promise<void> {
    this.asking = "";
    // 本物の返事は答えより後に届く。呼び出し元が答えを記録し始めてから流す
    setImmediate(() => this.reply(allow ? "許可されました" : "拒否されました"));
  }

  // ターンが開いたままなのは許可を待っているあいだだけ。本物と同じく、確認を取り下げてからターンを終える
  async interrupt(): Promise<void> {
    if (this.asking === "") return;
    this.emit({ kind: "permission_resolved", requestID: this.asking, outcome: "expired", at: new Date() });
    this.asking = "";
    this.emit({ kind: "turn_end", sessionID: this.sessionID, text: "", isError: false, at: new Date() });
  }

  async stop(): Promise<void> {
    this.kill();
  }

  kill(): void {
    this.closed = true;
    this.wake();
  }

  private reply(text: string): void {
    this.emit({ kind: "message", role: "assistant", text, at: new Date() });
    this.emit({ kind: "turn_end", sessionID: this.sessionID, text: "", isError: false, at: new Date() });
  }

  private emit(ev: timeline.Event): void {
    this.queue.push(ev);
    this.wake();
  }

  commands = async () => undefined;
  models = async () => undefined;
  applied = async () => undefined;
  planUsage = async () => undefined;
  contextUsage = async () => undefined;
  async applySandbox(): Promise<void> {}
  async applyChoice(): Promise<void> {}
}
