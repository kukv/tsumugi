import {
  type CanUseTool,
  type ModelInfo,
  type Options,
  type PermissionResult,
  type Query,
  query,
  type SDKUserMessage,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
// 起動した claude を Agent SDK の query() で動かす。
// 利用者の文は入力の流れ(AsyncIterable)で渡し続け、SDK のメッセージを時系列の記録に写して流す。
import { randomUUID, type UUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PassThrough, type Readable } from "node:stream";
import type { Process } from "../../../app/session/cli";
import type * as activity from "../../../domain/activity/activity";
import type * as attachment from "../../../domain/attachment/attachment";
import type * as command from "../../../domain/command/command";
import { ConflictError, errorText } from "../../../domain/errors";
import * as model from "../../../domain/model/model";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import { trimSpace } from "../../../domain/strings";
import * as timeline from "../../../domain/timeline/timeline";
import type * as usage from "../../../domain/usage/usage";
import { ActivityTracker } from "./activity";
import {
  appliedOf,
  commandsOf,
  contextOf,
  modelsOf,
  permissionExpired,
  permissionRequest,
  planOf,
  ReplyTracker,
} from "./protocol";
import type { FlagSandbox } from "./sandbox";

// 使用率の問い合わせに CLI が答えるのを待つ上限の既定。答えなければ取れなかったことにする
// (Manager は動いているプロセスに順に問い合わせるので、1 つが答えないと全体が止まる)。
const defaultUsageTimeoutMs = 5000;

// サンドボックスの範囲を送り直して、claude が受け付けたと答えるのを待つ上限の既定。
// 答えなければ投げる(待ち続けると、送り直しを呼んだリードの道具の呼び出しが返らない)。
const defaultApplyTimeoutMs = 5000;

// ProcessConfig は ClaudeProcess の省略できる指定。
export type ProcessConfig = {
  // 使用率の問い合わせを待つ上限(ミリ秒)。既定は defaultUsageTimeoutMs。
  readonly usageTimeoutMs?: number;
  // サンドボックスの範囲から、送る指定を組む。起動のときにサンドボックスを掛けたときだけ、同じ環境で組むものをアダプターが渡す。
  // 無ければ applySandbox は何もしない。
  readonly sandboxSettings?: (scope: sandbox.Scope) => FlagSandbox;
  // サンドボックスの範囲を送り直して答えを待つ上限(ミリ秒)。既定は defaultApplyTimeoutMs。
  readonly applyTimeoutMs?: number;
};

// withTimeout は ask を呼び、ms 以内に決まらなければ fallback を返す。ask が投げたとき(同期でも)も fallback を返す。
// どちらも、SDK の API の形が変わったことを追えるように、what を添えてログに残す。
async function withTimeout<T>(what: string, ask: () => Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ask(),
      new Promise<T>((r) => {
        timer = setTimeout(() => {
          console.warn("claude への問い合わせが時間切れです", { what, ms });
          r(fallback);
        }, ms);
      }),
    ]);
  } catch (e) {
    console.warn("claude への問い合わせに失敗しました", { what, err: errorText(e) });
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

// 終了時のエラーに添える stderr の末尾の大きさ。
const stderrTail = 8 << 10;

// Spawned は spawnClaudeCodeProcess が返すプロセス。stderr があれば、終了時のエラーに添える末尾を読む
// (spawnGroup の GroupProcess は stderr を持つ。SDK の SpawnedProcess の型には無い)。
// killSync があれば、kill はそれで止める(spawnGroup の GroupProcess は持つ。Windows でも taskkill を待ってから戻る)。
export type Spawned = SpawnedProcess & { readonly stderr?: Readable | null; killSync?(): void };

export type Spawner = (o: SpawnOptions) => Spawned;

// ProcessParts は ClaudeProcess が Options に差し込む部品。
type ProcessParts = Required<Pick<Options, "canUseTool" | "spawnClaudeCodeProcess">>;

// exitText は claude が 0 でないコードで終わったときの記録の文。
function exitText(code: number, stderr: string): string {
  let text = `claude が終了しました（コード ${code}）`;
  // 末尾だけを残したので、先頭で文字が欠けていることがある(壊れた文字は落とす)
  const s = trimSpace(stderr.replaceAll("\uFFFD", ""));
  if (s !== "") text += `: ${s}`;
  return text;
}

// withStdout は p の stdout だけを stdout に替えたものを返す(ほかは p に任せる)。
function withStdout(p: SpawnedProcess, stdout: Readable): SpawnedProcess {
  // on・once・off は "exit" と "error" の重ね書きなので、まとめて渡せるように緩めて呼ぶ
  type Listen = (event: "exit" | "error", listener: never) => unknown;
  const e = p as unknown as { on: Listen; once: Listen; off: Listen };
  const w = {
    stdin: p.stdin,
    stdout,
    get killed() {
      return p.killed;
    },
    get exitCode() {
      return p.exitCode;
    },
    get signalCode() {
      return p.signalCode;
    },
    kill: (sig: NodeJS.Signals) => p.kill(sig),
    on: (event: "exit" | "error", listener: never) => {
      e.on(event, listener);
      return w;
    },
    once: (event: "exit" | "error", listener: never) => {
      e.once(event, listener);
      return w;
    },
    off: (event: "exit" | "error", listener: never) => {
      e.off(event, listener);
      return w;
    },
  };
  return w;
}

type ContentBlock = Exclude<SDKUserMessage["message"]["content"], string>[number];
type ImageBlock = Extract<ContentBlock, { type: "image" }>;

function imageBlock(f: attachment.Attachment, data: Buffer): ImageBlock {
  // inline の添付は画像だけなので、種類は "" にならない
  const media_type = f.media as Exclude<attachment.Media, "">;
  return { type: "image", source: { type: "base64", media_type, data: data.toString("base64") } };
}

// Channel は 1 人が読む、閉じられる非同期の列。容量の上限は持たない。
class Channel<T> implements AsyncIterable<T> {
  #buf: T[] = [];
  #closed = false;
  #wake: (() => void) | undefined;

  get closed(): boolean {
    return this.#closed;
  }

  push(v: T): void {
    if (this.#closed) return;
    this.#buf.push(v);
    this.#notify();
  }

  close(): void {
    this.#closed = true;
    this.#notify();
  }

  #notify(): void {
    const w = this.#wake;
    this.#wake = undefined;
    w?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      while (this.#buf.length > 0) yield this.#buf.shift() as T;
      if (this.#closed) return;
      await new Promise<void>((r) => {
        this.#wake = r;
      });
    }
  }
}

// ClaudeProcess は query() で動かす claude。build に、許可確認と起動の部品を差し込んだ Options を作らせる。
export class ClaudeProcess implements Process {
  readonly ai = "claude";
  readonly #events = new Channel<timeline.Event>();
  readonly #input = new Channel<SDKUserMessage>();
  readonly #recordIDs = new Map<string, string>(); // claude に渡した ID → 記録での発言の ID
  // 返事を待っている許可確認(request_id → SDK への返事)。
  readonly #pending = new Map<string, (r: PermissionResult | null) => void>();
  readonly #activities = new ActivityTracker();
  #onActivities: () => void = () => {};
  readonly #query: Query;
  readonly #commands: Promise<command.Command[] | undefined>;
  readonly #models: Promise<model.Model[] | undefined>;
  readonly #modelInfos: Promise<readonly ModelInfo[]>;
  readonly #exited: Promise<void>;
  #markExited: () => void = () => {};
  #hasExited = false;
  #proc: Spawned | undefined;
  #tail: Buffer = Buffer.alloc(0);
  // stop が呼ばれたか(自分で止めたあとは error を出さない)。
  #stopped = false;
  // claude の stdout が閉じたか。閉じたあとの取り下げ(SDK の後片づけ)は期限切れにしない。
  #outputEnded = false;

  readonly #usageTimeoutMs: number;
  readonly #sandboxSettings: ProcessConfig["sandboxSettings"];
  readonly #applyTimeoutMs: number;

  constructor(build: (parts: ProcessParts) => Options, spawn: Spawner, config: ProcessConfig = {}) {
    this.#usageTimeoutMs = config.usageTimeoutMs ?? defaultUsageTimeoutMs;
    this.#sandboxSettings = config.sandboxSettings;
    this.#applyTimeoutMs = config.applyTimeoutMs ?? defaultApplyTimeoutMs;
    this.#exited = new Promise((r) => {
      this.#markExited = () => {
        this.#hasExited = true;
        r();
      };
    });
    const options = build({ canUseTool: this.#canUseTool, spawnClaudeCodeProcess: (o) => this.#spawn(o, spawn) });
    this.#query = query({ prompt: this.#input, options });
    // 一覧は initialize の返事。返事の無いままプロセスが終わったら undefined
    this.#commands = this.#query.supportedCommands().then(
      (cmds): command.Command[] | undefined => commandsOf(cmds),
      (): command.Command[] | undefined => undefined,
    );
    const infos = this.#query.supportedModels();
    this.#modelInfos = infos.catch(() => []);
    this.#models = infos.then(
      (models): model.Model[] | undefined => modelsOf(models),
      (): model.Model[] | undefined => undefined,
    );
    void this.#pump();
  }

  events(): AsyncIterable<timeline.Event> {
    return this.#events;
  }

  activities(): readonly activity.Activity[] {
    return this.#activities.list();
  }

  onActivities(listener: () => void): void {
    this.#onActivities = listener;
  }

  commands(): Promise<command.Command[] | undefined> {
    return this.#commands;
  }

  models(): Promise<model.Model[] | undefined> {
    return this.#models;
  }

  // applied は get_settings で問い合わせる。SDK の Query にあるが型定義に無いので、変わりうる(名前が変わる・消える)。
  // 投げたときと、上限の時間のうちに答えが無いときは ok を false にして返す。
  // 上限は initialize の返事(モデルの一覧)が届いてから数える(起動に時間がかかっても、時間切れにしない)。
  async applied(): Promise<model.Applied | undefined> {
    const infos = await this.#modelInfos;
    const q = this.#query as unknown as { getSettings(): Promise<unknown> };
    return withTimeout<model.Applied | undefined>(
      "実際のモデルとエフォート",
      async () => appliedOf(await q.getSettings(), infos),
      this.#usageTimeoutMs,
      undefined,
    );
  }

  // planUsage は SDK の試験的な API で問い合わせる。形が変わりうる(名前が変わる・消える)ので、投げたときも ok を false にして返す。
  // 上限の時間のうちに答えが無いときも undefined。手元の記録を読む分(behaviors)は使わないので飛ばす。
  planUsage(): Promise<usage.Plan | undefined> {
    const takenAt = new Date();
    return withTimeout<usage.Plan | undefined>(
      "使用率",
      async () =>
        planOf(
          await this.#query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
          takenAt,
        ),
      this.#usageTimeoutMs,
      undefined,
    );
  }

  // contextUsage は内訳を数える API の呼び出しを省いた summary で問い合わせる。
  // 投げたときと、上限の時間のうちに答えが無いときは ok を false にして返す。
  contextUsage(): Promise<usage.Context | undefined> {
    return withTimeout<usage.Context | undefined>(
      "コンテキストの使用量",
      async () => contextOf(await this.#query.getContextUsage({ detail: "summary" })),
      this.#usageTimeoutMs,
      undefined,
    );
  }

  // applySandbox は scope で組んだサンドボックスの指定を、flag の設定として送る。次の Bash から効く。
  // サンドボックスを掛けずに起動した(組むものが無い)ときは何もしない(Windows と、off で起動したもの)。
  // claude が受け付けたと答えるまで、上限の時間だけ待つ。終わっているか、断られたか、答えが無ければ投げる。
  async applySandbox(scope: sandbox.Scope): Promise<void> {
    const build = this.#sandboxSettings;
    if (build === undefined) return;
    await this.#applySettings({ sandbox: build(scope) }, "サンドボックスの範囲");
  }

  // applyChoice は選んだモデルとエフォートを flag の設定として送る。既定のものは送らない
  // (null で消すと、利用者の普段の設定ではなく Claude Code の初期値になる)。
  // 断られた理由は利用者が選び直す手がかりなので、internal に隠れないよう ConflictError に包む。
  async applyChoice(choice: model.Choice): Promise<void> {
    try {
      await this.#applySettings(
        {
          ...(choice.model === undefined ? {} : { model: choice.model.toString() }),
          ...(choice.effort === "" ? {} : { effortLevel: choice.effort }),
        },
        "モデルとエフォート",
      );
    } catch (cause) {
      throw new ConflictError(`モデルを切り替えられません: ${errorText(cause)}`, { cause });
    }
  }

  // applySettings は flag の設定を送り、claude が受け付けたと答えるまで、上限の時間だけ待つ。
  async #applySettings(settings: Parameters<Query["applyFlagSettings"]>[0], what: string): Promise<void> {
    if (this.#input.closed) throw new Error("claude に送れません: プロセスは終わっています");
    const ms = this.#applyTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.#query.applyFlagSettings(settings),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`claude が${what}を受け付けません: ${ms} ミリ秒のうちに答えがありません`)),
            ms,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  // sendUser は画像を文の前に並べて送る。画像が無ければ文だけの形で送る。
  // 読めない画像(消されたなど)は除く。文に置き場所を書いてあるので、エージェントには無いことが分かる。
  // ID が空でも新しい ID を付ける。付けないと、ほかの発言とまとめて 1 つのターンで読まれたときに、そのことが応答から分からない。
  async sendUser(
    text: string,
    images: readonly attachment.Attachment[],
    messageID: string,
    recordID = "",
  ): Promise<void> {
    const blocks: ImageBlock[] = [];
    for (const f of images) {
      try {
        blocks.push(imageBlock(f, await readFile(f.path.toString())));
      } catch (e) {
        console.warn("添付の画像を読めないので、文だけを送ります", { path: f.path.toString(), err: errorText(e) });
      }
    }
    if (this.#input.closed) throw new Error("claude に送れません: プロセスは終わっています");
    const content = blocks.length === 0 ? text : [...blocks, { type: "text" as const, text }];
    const m: SDKUserMessage = { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
    const uuid = messageID === "" ? randomUUID() : (messageID as UUID);
    if (recordID !== "") this.#recordIDs.set(uuid, recordID);
    this.#input.push({ ...m, uuid });
  }

  // interrupt は中断を送る。返事は待たない。届かなかったときはログに残す。
  async interrupt(): Promise<void> {
    if (this.#input.closed) throw new Error("claude に送れません: プロセスは終わっています");
    this.#sendInterrupt();
  }

  #sendInterrupt(): void {
    this.#query.interrupt().catch((e: unknown) => {
      if (!this.#stopped && !this.#hasExited) console.warn("claude に中断を送れません", { err: errorText(e) });
    });
  }

  // respondPermission は待っている許可確認に答える。取り下げられた(期限切れ)か知らない request_id には何もしない。
  // 許可では input を道具の入力として返す(AskUserQuestion の答えを入れた入力など)。オブジェクトでなければ元の入力のまま動かす。
  async respondPermission(requestID: string, allow: boolean, input: unknown, denyMessage: string): Promise<void> {
    const resolve = this.#pending.get(requestID);
    if (resolve === undefined) return;
    this.#pending.delete(requestID);
    if (!allow) {
      resolve({ behavior: "deny", message: denyMessage });
      return;
    }
    const updated =
      typeof input === "object" && input !== null && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : undefined;
    resolve(updated === undefined ? { behavior: "allow" } : { behavior: "allow", updatedInput: updated });
  }

  // stop は中断 → stdin を閉じる → timeoutMs 待つ → 子孫ごと止める、の順で止め、終わるまで待つ。終わっていれば何もしない。
  // 子孫を止めるのは spawnGroup の kill(POSIX はグループに SIGKILL、Windows は taskkill /T /F)。
  // spawnGroup は残った子孫を片づけてから exit を知らせるので、待つのは最大で timeoutMs と片づけの約 1 秒。
  async stop(timeoutMs: number): Promise<void> {
    if (this.#hasExited) return;
    this.#stopped = true;
    if (!this.#input.closed) this.#sendInterrupt();
    // 入力の流れを閉じると、SDK が claude の stdin を閉じる(close() と違い、SDK 自身の kill の時計は動かさない)。
    // canUseTool を渡しているので、SDK が stdin を閉じるのは今のターンが終わってから(waitForRunEnd)。
    // 中断でターンが終わらなければ、timeoutMs のあとに止める
    this.#input.close();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      this.#exited.then(() => false),
      new Promise<boolean>((r) => {
        timer = setTimeout(() => r(true), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    if (!timedOut) return;
    if (this.#proc === undefined) {
      // まだ起動していない(SDK が起動の前に断った)ときは SDK に片づけさせる。exit は来ないので待たない
      this.#query.close();
      return;
    }
    this.#proc.kill("SIGKILL");
    await this.#exited;
  }

  // kill は子孫ごとすぐに止める。終わるのを待たない。起動していない・もう終わっているときは何もしない。投げない。
  // 片づけが上限に当たったときに呼ぶ(アプリはすぐ終えるので、止めたあとの記録は読まない)。
  kill(): void {
    const p = this.#proc;
    if (p === undefined || this.#hasExited) return;
    this.#stopped = true;
    try {
      if (p.killSync !== undefined) p.killSync();
      else p.kill("SIGKILL");
    } catch (e) {
      console.warn("claude を止められません", { err: errorText(e) });
    }
  }

  // spawn で起動し、SDK には stdout を差し替えたものを返す。
  // 孫が stdout を持ったままだと、親の側のパイプを閉じても(spawnGroup は exit の 2 秒後に destroy する)'end' が来ず、
  // SDK の読み手が終わらない。閉じたら差し替えた側を end して、events() を閉じられるようにする。
  #spawn(o: SpawnOptions, spawn: Spawner): SpawnedProcess {
    const p = spawn(o);
    this.#proc = p;
    p.stderr?.on("data", (b: Buffer | string) => this.#appendTail(typeof b === "string" ? Buffer.from(b) : b));
    const stdout = new PassThrough();
    p.stdout.pipe(stdout);
    p.stdout.once("close", () => {
      this.#outputEnded = true;
      if (!stdout.writableEnded) stdout.end();
    });
    p.stdout.once("end", () => {
      this.#outputEnded = true;
    });
    p.once("exit", () => this.#markExited());
    p.on("error", () => {
      // 起動できなかった(pid が無い)ときは exit が来ないので、ここで終わったことにする
      if ((p as { pid?: number }).pid === undefined) this.#markExited();
    });
    return withStdout(p, stdout);
  }

  #appendTail(b: Buffer): void {
    const all = Buffer.concat([this.#tail, b]);
    this.#tail = all.length > stderrTail ? all.subarray(all.length - stderrTail) : all;
  }

  // canUseTool は許可確認を記録にし、respondPermission の返事を待つ。
  // CLI が取り下げた(signal の abort)ら期限切れの記録を出し、何も返さない(null。SDK は CLI に返事を書かない)。
  readonly #canUseTool: CanUseTool = (toolName, input, options) =>
    new Promise((settle) => {
      const id = options.requestId;
      if (options.signal.aborted) {
        settle(null);
        return;
      }
      // 待っているあいだは、まだ動いていないので数えない
      this.#activities.wait(options.toolUseID);
      this.#onActivities();
      const resolve = (r: PermissionResult | null) => {
        this.#activities.resume(options.toolUseID);
        this.#onActivities();
        settle(r);
      };
      this.#pending.set(id, resolve);
      options.signal.addEventListener(
        "abort",
        () => {
          if (this.#pending.get(id) !== resolve) return;
          this.#pending.delete(id);
          // 終わるときの SDK の後片づけでも abort されるので、そのときは期限切れにしない
          if (!this.#stopped && !this.#outputEnded) this.#events.push(permissionExpired(id));
          resolve(null);
        },
        { once: true },
      );
      this.#events.push(permissionRequest(toolName, input, options));
    });

  // pump は SDK のメッセージを記録にして流し、終わったら 0 でない終了コード(自分で止めたときを除く)を error にして閉じる。
  async #pump(): Promise<void> {
    let failure: { readonly e: unknown } | undefined;
    const replies = new ReplyTracker(this.#recordIDs);
    try {
      for await (const m of this.#query) {
        for (const ev of replies.eventsOf(m)) this.#events.push(ev);
        if (this.#activities.observe(m)) this.#onActivities();
      }
    } catch (e) {
      failure = { e };
    }
    this.#input.close();
    // 読み終えても claude が残っていれば(SDK が断ったときなど)、SDK に止めさせる
    if (!this.#hasExited) this.#query.close();
    if (this.#proc !== undefined) await this.#exited;
    for (const resolve of this.#pending.values()) resolve(null);
    this.#pending.clear();
    const text = this.#errorText(failure);
    if (text !== "") this.#events.push({ kind: "error", at: new Date(), text });
    this.#events.close();
  }

  // errorText は終わったときに出す error の文。出さないなら空。
  #errorText(failure: { readonly e: unknown } | undefined): string {
    if (this.#stopped) return "";
    const p = this.#proc;
    // SDK が断って(initialize の返事が onFailure: "block" に応じないなど)子を止めたときは、終了コードの文では理由が消えるので、
    // SDK の例外の文を使う(ガードを掛けられなかったことが見えるように)。SDK が止めたかは killed で見る。
    // spawnGroup の killed は、生きている子にこちら側(SDK・取り消しの signal)からシグナルを送れたときだけ true になり、
    // 子がシグナルで終わったか、受けて自分で終わったか(143 など)には関わらない。外から止められた(OOM など)ときは false。
    // 自分の stop で止めたときは、上で先に返している
    if (failure !== undefined && p?.killed === true) {
      return `claude との通信が停止しました: ${errorText(failure.e)}`;
    }
    // シグナルで止まったときは -1
    const code = p === undefined ? null : (p.exitCode ?? (p.signalCode ? -1 : null));
    if (code !== null && code !== 0) return exitText(code, this.#tail.toString("utf8"));
    if (failure === undefined) return "";
    if (p === undefined) return `claude を起動できません: ${errorText(failure.e)}`;
    return `claude との通信が停止しました: ${errorText(failure.e)}`;
  }
}
