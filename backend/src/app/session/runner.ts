// エージェント 1 体のプロセス。起動と停止、届く記録の読み取り、許可確認の待ち、送信と、読まれなかったときのための控え。
import type * as activity from "../../domain/activity/activity";
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import type * as command from "../../domain/command/command";
import { ConflictError, errorText, NotFoundError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import { compare } from "../../domain/strings";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type { Process, StartOptions } from "./cli";
import type { Deps } from "./deps";
import type { Journal } from "./journal";
import type { Models } from "./models";

// stopTimeoutMs はプロセスを止めるときに、自分から終わるのを待つ上限。過ぎたら kill する。
const stopTimeoutMs = 5000;

// errClosing は stopAll のあと(アプリを終える途中)に、起動しようとしたことを表す。
const errClosing = "アプリを終了しています";

// Request は待っている許可確認の、返事に要る中身。
type Request = {
  readonly toolName: string;
  readonly input: unknown;
};

// Started は ensureStarted の結果。resumption は、この呼び出しで起動し、書き直しがまだ済んでいないときだけ入る。
type Started = {
  readonly p: Process;
  readonly resumption: timeline.Resumption | undefined;
};

// Runner はエージェント 1 体のプロセスを持つ。止まってもこの値は残り、次の起動でまた使う。
// ロックの決まりは session.ts のコメントに書く。ここでは op を取らない。mu は Journal のもの。
export class Runner {
  private readonly deps: Deps;
  private readonly journal: Journal;
  private readonly models: Models;
  private readonly isClosing: () => boolean; // stopAll のあとか
  private readonly restartLost: () => Promise<void>; // 消えたセッションを始め直す(Session)

  private proc: Process | undefined; // 動いていなければ undefined
  private done: Promise<void> | undefined; // proc の記録を読み終えたら決まる
  private readonly pending = new Map<string, Request>(); // 待っている許可確認の requestID → 届いた確認
  private latestCommands: readonly command.Command[] = []; // 自分のプロセスが最後に知らせたコマンドの一覧。止めたあとも持ち続ける

  private choice: model.Choice = model.defaultChoice; // proc に効かせたモデルとエフォート。op を持って読み書きする
  private startedOnce = false;
  private started = false; // proc がセッションを始めたか(session が届いたか)
  private unread: timeline.MessageEvent[] = []; // セッションが始まる前に proc に送ったメッセージ。始まれば空にする
  private lost = false; // 再開するセッションの記録が消えていた。unread を新しいセッションに送り直すまで true
  private submittedTo: Process | undefined; // 最後にメッセージを渡そうとしたプロセス

  constructor(
    deps: Deps,
    journal: Journal,
    models: Models,
    isClosing: () => boolean,
    restartLost: () => Promise<void>,
  ) {
    this.deps = deps;
    this.journal = journal;
    this.models = models;
    this.isClosing = isClosing;
    this.restartLost = restartLost;
  }

  // current は今のプロセスを返す。mu を持って呼ぶ(ほかの状態と同じ区間で見るため)。
  // 例外は killAll で、詰まったロックを待たずに読む。
  current(): Process | undefined {
    return this.proc;
  }

  // running は mu を取って、今のプロセスを返す。動いていなければ undefined。
  running(): Promise<Process | undefined> {
    return this.journal.mu.run(async () => this.proc);
  }

  // isUntouched は、p が今のプロセスのままで、まだ何も渡しておらず、止めても記録が増えないかを返す。mu を持って呼ぶ。
  isUntouched(p: Process): boolean {
    return this.proc === p && this.submittedTo !== p && !this.lost && this.pending.size === 0;
  }

  // runningAI は動いているプロセスの AI を返す。動いていなければ undefined。op を持って呼ぶ。
  async runningAI(): Promise<model.AI | undefined> {
    return (await this.running()) === undefined ? undefined : this.choice.ai;
  }

  // isPending は requestID の許可確認を待っているかを返す。mu を持って呼ぶ(記録と同じ時点で見るため)。
  isPending(requestID: string): boolean {
    return this.pending.has(requestID);
  }

  // ownCommands は自分のプロセスから届いたコマンドの一覧を返す。
  // 読んで返すだけなので mu を通さない(最後に確定した一覧が見える)
  ownCommands(): readonly command.Command[] {
    return this.latestCommands;
  }

  // activities はいま動いているサブエージェントとプロセスを返す。動いていなければ空。
  // 読んで返すだけなので mu を通さない
  activities(): readonly activity.Activity[] {
    return this.proc?.activities() ?? [];
  }

  // waiting は待っている許可確認と、返事を送るプロセスを返す。待っていない ID は NotFoundError。
  waiting(requestID: string): Promise<{ req: Request; p: Process }> {
    return this.journal.mu.run(async () => {
      const req = this.pending.get(requestID);
      // 待ちがあるのはプロセスが動いているあいだだけ(exited が待ちを空にしてから proc を外す)
      if (req === undefined || this.proc === undefined) {
        throw new NotFoundError(`permission request ${requestID}`);
      }
      return { req, p: this.proc };
    });
  }

  // resolve は返事を送った許可確認を待ちから外し、結果を保存して状態を進める。op を持って呼ぶ。
  resolve(ev: timeline.PermissionResolvedEvent, signal?: AbortSignal): Promise<void> {
    return this.journal.mu.run(async () => {
      // 返事のあいだにプロセスが終わったか確認が取り下げられたときは、無効として記録済み。二重に記録しない。
      if (!this.pending.has(ev.requestID)) return;
      this.pending.delete(ev.requestID);
      await this.journal.recordLocked(ev, signal);
      this.journal.setStatusLocked(agent.next(this.journal.status, ev.kind, this.pending.size > 0));
    });
  }

  // advance はメッセージを送る前に状態を進める。送った直後に届く turn_end の idle を、あとから上書きしないため。
  // 許可確認を待っているあいだは waiting のままにする(画面の返事待ちを消さないため)。
  advance(): Promise<void> {
    return this.journal.mu.run(async () => {
      this.journal.setStatusLocked(agent.next(this.journal.status, "message", this.pending.size > 0));
    });
  }

  // submit は ev を p に送る。messageID は claude に渡す発言の ID で、初めて送るときだけ渡す(送り直しでは空)。
  // セッションが始まるまでは、読まれずに終わったときに送り直せるよう控えておく。
  async submit(p: Process, ev: timeline.MessageEvent, messageID = ""): Promise<void> {
    // 送るのに失敗しても、届いていないとは言い切れないので、送る前に覚える
    this.submittedTo = p;
    // 送った直後に終わっても漏れないよう、送る前に控える
    const held = await this.journal.mu.run(async () => {
      const held = !this.started;
      if (held) this.unread.push(ev);
      return held;
    });
    try {
      await p.sendUser(timeline.prompt(ev), attachment.inlined(ev.attachments ?? []), messageID, ev.messageID);
    } catch (err) {
      if (held) {
        // 送れなかった分は、呼び出し側が溜めたままにするか、利用者が送り直す
        await this.journal.mu.run(async () => {
          this.unread.pop();
        });
      }
      throw err;
    }
  }

  // isLost はセッションの記録が消えていたと分かっているかを返す。
  isLost(): Promise<boolean> {
    return this.journal.mu.run(async () => this.lost);
  }

  // lostMessages は、セッションの記録が消えていたなら、読まれなかったメッセージの写しを返す。消えていなければ undefined。
  lostMessages(): Promise<timeline.MessageEvent[] | undefined> {
    return this.journal.mu.run(async () => (this.lost ? [...this.unread] : undefined));
  }

  // recovered は、読まれなかったメッセージを溜め置きに移し終えたあとに、消えていた印と控えを空にする。mu を持って呼ぶ。
  recovered(): void {
    this.lost = false;
    this.unread = [];
  }

  // stop はプロセスを止め、pump が記録を読み終えるまで待つ。op を持って呼ぶ。
  // 待つあいだ pump は mu だけを取って読み続けるので、詰まらない。
  async stop(): Promise<void> {
    const { p, done } = await this.journal.mu.run(async () => ({ p: this.proc, done: this.done }));
    if (p === undefined) return;
    await p.stop(stopTimeoutMs);
    await done;
  }

  // ensureStarted は動いているプロセスを返す。なければ起動し、記録を読む仕事を立てる。op を持って呼ぶ。
  // planned はこれから記録する書き直しの再開。無ければ記録から決める(書き直しが済まないうちは、同じ戻り先で起動する)。
  async ensureStarted(
    t: task.Task,
    a: agent.Member,
    planned: timeline.Resumption | undefined,
    signal?: AbortSignal,
  ): Promise<Started> {
    const { id, mu } = this.journal;
    await this.switchChoice(a.choice);
    const running = await mu.run(async () => {
      if (this.proc !== undefined) return this.proc;
      // stopAll のあとは起動しない。道具はアプリの中で動くので、ここで断る(stop のうしろに積まれた send も、道具の deliver も)
      if (this.isClosing()) throw new ConflictError(errClosing);
      this.journal.setStatusLocked("starting");
      return undefined;
    });
    if (running !== undefined) return { p: running, resumption: undefined };

    // 起動は mu を外して待つ(op は持ったまま)
    let started: { ok: true; p: Process } | { ok: false; err: unknown };
    let resumption = planned;
    try {
      if (resumption === undefined) resumption = timeline.resumption(await this.deps.timeline.list(id, signal));
      const cli = this.deps.clis[a.choice.ai];
      // リードは作業フォルダがリポでないので、写しは無い。リポの設定を写しから読ませるのは Claude Code だけ(Codex はリポの設定を読まない)
      if (a.role === "agent" && a.choice.ai === "claude") await this.deps.configRoots.prepare(a, signal);
      const opts = await cli.prepare(await this.spec(t, a, resumption, signal), signal);
      started = { ok: true, p: await cli.start(opts, signal) };
    } catch (err) {
      started = { ok: false, err };
    }
    return mu.run(async () => {
      if (!started.ok) {
        this.journal.setStatusLocked("stopped");
        throw started.err;
      }
      const p = started.p;
      const done = Promise.withResolvers<void>();
      this.proc = p;
      // 保存しない値なので、変わるたびにそのまま知らせる。プロセスが終わって空になることは、状態の変化で伝わる
      p.onActivities(() => this.deps.publisher.publish({ type: "AgentActivitiesChanged", agent: id }));
      this.done = done.promise;
      this.choice = a.choice;
      this.started = false;
      this.unread = [];
      // エージェントは呼び出しより長く動くので、呼び出しの signal を引き継がない
      void this.pump(p, done.resolve).catch((err: unknown) =>
        console.error("エージェントの記録を読めません", { agent: id.toString(), err: errorText(err) }),
      );
      void this.watchCommands(a.choice.ai, p).catch((err: unknown) =>
        console.error("コマンドの一覧を保存できません", { agent: id.toString(), err: errorText(err) }),
      );
      void this.models
        .watch(a.choice.ai, p)
        .catch((err: unknown) =>
          console.error("モデルの一覧を保存できません", { agent: id.toString(), err: errorText(err) }),
        );
      void this.watchApplied(p);
      return { p, resumption };
    });
  }

  // spec は起動の指定を組み、セッション ID があれば resume に入れる。
  // 書き直しが済んでいなければ、戻り先も入れる(戻り先が無ければ再開せず、新しいセッションで始める)。
  private async spec(
    t: task.Task,
    a: agent.Member,
    resumption: timeline.Resumption | undefined,
    signal?: AbortSignal,
  ): Promise<StartOptions> {
    const opts = await this.deps.spec(t, a, signal);
    // 一時の確かめ: アプリを起動して最初の claude を、続きから起動しない
    const resume = this.startedOnce ? a.session() : undefined;
    this.startedOnce = true;
    if (resumption === undefined || !resumption.rewound) return { ...opts, resume, resumeAt: "" };
    const resumeAt = resumption.resumeAt;
    return { ...opts, resume: resumeAt === undefined ? undefined : resume, resumeAt: resumeAt ?? "" };
  }

  // switchChoice は手の空いているプロセスに、そのメンバーの選んだモデルとエフォートを効かせる。op を持って呼ぶ。
  // 返事の途中(作業中と返事待ち)では変えず、手が空いてから渡すメッセージで効かせる。
  // 既定に戻すときは、動いているプロセスに戻す手段が無いので止める(呼び出し元が、続きから起動し直す)。
  private async switchChoice(want: model.Choice): Promise<void> {
    const p = await this.journal.mu.run(async () => (this.journal.status === "idle" ? this.proc : undefined));
    if (p === undefined || this.choice.equals(want)) return;
    if (this.choice.resets(want)) {
      await this.stop();
      return;
    }
    await p.applyChoice(want);
    this.choice = want;
    void this.watchApplied(p);
  }

  // watchApplied は p が実際に使うモデルとエフォートを問い合わせ、効かせた選択と一緒に保存する。
  // 取れないときと、待つあいだに選択かプロセスが替わったときは保存しない。保存の失敗はログに残すだけで、投げない。
  // op は取らない(送信を待たせないため)。choice と proc は読んで比べるだけなので同期で読む。
  async watchApplied(p: Process): Promise<void> {
    const { id } = this.journal;
    const choice = this.choice;
    const got = await p.applied();
    if (got === undefined || this.proc !== p || !this.choice.equals(choice)) return;
    try {
      await this.deps.applied.save({ agent: id, choice, applied: got });
    } catch (err) {
      console.error("実際のモデルとエフォートを保存できません", { agent: id.toString(), err: errorText(err) });
    }
  }

  // watchCommands はプロセスが知らせるコマンドの一覧を受け取り、手元に持って最後の一覧として保存する。
  // 一覧が取れないままプロセスが終わったら、何もせずに終わる。保存に失敗してもログに残すだけにする。
  private async watchCommands(ai: model.AI, p: Process): Promise<void> {
    const cmds = await p.commands();
    if (cmds === undefined) return;
    const stale = await this.journal.mu.run(async () => {
      // 新しいプロセスがもう動いていたら、古いプロセスの一覧で上書きしない(終わった直後で proc が無ければ受け取る)
      const stale = this.proc !== undefined && this.proc !== p;
      if (!stale) this.latestCommands = cmds;
      return stale;
    });
    if (stale) return;
    try {
      await this.deps.commands.saveLast(ai, cmds);
    } catch (err) {
      console.error("コマンドの一覧を保存できません", { agent: this.journal.id.toString(), err: errorText(err) });
    }
  }

  // pump はプロセスの記録を events が閉じるまで読み続け、終わったら exited で片づける。mu だけを取り、op は取らない
  // (stop が op を持ったまま done を待つため)。events の読み手はここだけ。
  // 途中でやめると CLI のプロセス側の送り手が詰まるので、保存に失敗しても読み続ける。
  private async pump(p: Process, done: () => void): Promise<void> {
    try {
      try {
        for await (const ev of p.events()) {
          await this.handle(ev);
        }
      } finally {
        // 読むのが投げて終わっても、待ちと状態を片づけ、次の send が起動できるようにする
        await this.exited();
      }
    } finally {
      done();
    }
  }

  // handle はプロセスから届いた記録を 1 件扱う。保存 → 発行 → 状態の更新の順。保存に失敗したら何も発行せず、待ちも変えない。
  private async handle(ev: timeline.Event): Promise<void> {
    const { id, mu } = this.journal;
    const sessionID = await mu.run(async () => {
      // セッションが無かったことは、終わったあとに始め直して利用者に知らせる。続く「終了しました」のエラーも出さない
      if (ev.kind === "session_lost" || (this.lost && ev.kind === "error")) {
        this.lost = true;
        return undefined;
      }
      if (ev.kind === "session") {
        this.started = true;
        this.unread = [];
      }
      // 答えたのとすれ違って取り下げが届いたときは、答えた結果を記録済み。二重に記録しない。
      if (ev.kind === "permission_resolved" && !this.pending.has(ev.requestID)) return undefined;
      try {
        await this.deps.timeline.append(id, ev);
      } catch (err) {
        console.error("エージェントの記録を保存できません", {
          agent: id.toString(),
          kind: ev.kind,
          err: errorText(err),
        });
        return undefined;
      }
      // 発行より先に待ちを出し入れする。発行を受けて画面が timeline を取り直したとき、記録と待ちが食い違わないように。
      if (ev.kind === "permission_request") {
        this.pending.set(ev.requestID, { toolName: ev.toolName, input: ev.input });
      }
      if (ev.kind === "permission_resolved") {
        this.pending.delete(ev.requestID);
      }
      this.journal.publishLocked(ev);
      this.journal.setStatusLocked(agent.next(this.journal.status, ev.kind, this.pending.size > 0));
      return ev.kind === "session" ? ev.sessionID : undefined;
    });

    if (sessionID !== undefined) {
      try {
        await this.saveSession(sessionID);
      } catch (err) {
        console.error("セッション ID を保存できません", { agent: id.toString(), err: errorText(err) });
      }
    }
  }

  // saveSession はエージェントのセッション ID をタスクに保存する。
  private async saveSession(raw: string): Promise<void> {
    const sid = agent.newSessionID(raw);
    await this.journal.updateAgent((a) => a.withSession(sid));
  }

  // exited はプロセスが終わったあとの片づけ。待っていた許可確認を無効として記録し、stopped にする。
  // 次の send が新しいプロセスを起動できるよう、proc を外すのと状態を変えるのを同じ区間で行う。
  private exited(): Promise<void> {
    const { id, mu } = this.journal;
    return mu.run(async () => {
      for (const requestID of [...this.pending.keys()].sort(compare)) {
        this.pending.delete(requestID);
        const ev: timeline.PermissionResolvedEvent = {
          kind: "permission_resolved",
          at: this.deps.now(),
          requestID,
          outcome: "expired",
        };
        try {
          await this.journal.recordLocked(ev);
        } catch (err) {
          console.error("許可確認の無効を保存できません", { agent: id.toString(), err: errorText(err) });
        }
      }
      this.proc = undefined;
      this.done = undefined;
      this.journal.setStatusLocked("stopped");
      if (this.lost) {
        // 溜め置きは op を持って触るので、pump の外でする(op を持ったまま pump の終わりを待つ stop と詰まらないように)
        void this.restartLost().catch((err: unknown) =>
          console.error("消えたセッションを始め直せません", { agent: id.toString(), err: errorText(err) }),
        );
      }
    });
  }
}
