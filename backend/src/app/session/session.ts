// エージェント 1 体のセッション。画面と道具から届く操作を、1 つずつ順に流す。
// プロセスは runner.ts、記録と状態は journal.ts、溜め置きの配達は courier.ts、発言の書き直しは rewrite.ts に置く。
import type * as activity from "../../domain/activity/activity";
import * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import * as command from "../../domain/command/command";
import { ConflictError, errorText, NotFoundError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type * as usage from "../../domain/usage/usage";
import { Serial } from "../internal/serial";
import type { Process } from "./cli";
import { Courier } from "./courier";
import type { Deps } from "./deps";
import { QueuedError } from "./errors";
import { Journal } from "./journal";
import type { Models } from "./models";
import type { StatusOf } from "./notice";
import * as rewriteImpl from "./rewrite";
import { Runner } from "./runner";

// errRetired は閉じている途中かアーカイブしたタスクのエージェントに、送ろうとしたことを表す。
const errRetired = "削除中かアーカイブ済みのタスクです";
const errRewriteRetired = "終了したタスクです";

// Incoming は、つないだ別の PC から届いた 1 通。via は送った PC の名前。
// admit は、受け付けてはいけなくなっていれば投げる(投げたものは、そのまま receive の呼び出し元に返る)。
// stage が record の呼び出しを通ると、記録する。
export type Incoming = {
  readonly text: string;
  readonly via: string;
  readonly admit: (stage: "start" | "record") => void;
};

// Received は receive の結果。記録していなければ receive は投げる。
export type Received =
  | { readonly kind: "accepted" }
  // 記録にはあるが、エージェントに渡せていない
  | { readonly kind: "recorded" }
  // 記録を読めないので、残ったか分からない
  | { readonly kind: "unconfirmed"; readonly messageID: string };

// Host は、登録簿(Manager)が全員の分を持つもの。
export type Host = {
  readonly models: Models;
  readonly isClosing: () => boolean; // stopAll のあとか。消えたセッションの始め直しで、エージェントを起こさない
  readonly statusOf: StatusOf; // 同じタスクのほかのエージェントの状態
};

// Session はエージェント 1 体のセッション。プロセスが止まっても残り、次の起動でまた使う。
//
// op は同じエージェントへの操作(send など)を直列にする。プロセスの起動と停止を挟んでも持ち続ける。
// mu(journal.mu)は、Runner の状態(プロセス・待っている許可確認・控えなど)、エージェントの状態、retired・context と、
// 記録とコンテキストの使用率の保存と発行を短く守る。
// プロセスの記録を読む仕事(Runner の pump)とコマンドの一覧を待つ仕事(watchCommands)は mu だけを取り、op は取らない。
// op を持ったまま停止を待っても詰まらないようにするため。
// sandbox はサンドボックスの範囲の送り直し(refreshSandbox)を直列にする。組んだ順に届けるため。中で mu を取る。
// op は取らない(リードの道具の呼び出しから呼ぶので、op を持って止めるのを待つ stop と止め合う)。
// 取る順は op → mu と sandbox → mu(op.run の中で mu.run を待ってよく、逆は書かない)。
// mu には待つ区間がある(記録の保存)ので、待たない区間でも、状態を書くものと状態を見て次にすることを決めるもの
// (advance・isRetired・waiting・retire・reinstate)は mu.run を通す。同期で書くと、待っている区間の途中に入り込む。
export class Session {
  private readonly deps: Deps;
  private readonly op = new Serial();
  private readonly sandbox = new Serial();
  private readonly journal: Journal;
  private readonly runner: Runner;
  private readonly courier: Courier;
  private readonly host: Host;

  private retired = false; // 閉じている途中。send・deliver を断り、起動しない
  private context: usage.Context | undefined; // 最後に取れたコンテキストの使用率。止めたあとも持ち続ける(保存もする)

  constructor(deps: Deps, host: Host, id: agent.ID) {
    this.deps = deps;
    this.host = host;
    this.journal = new Journal(deps, id);
    this.runner = new Runner(deps, this.journal, host.models, host.isClosing, () => this.restartLost());
    this.courier = new Courier(deps, host.statusOf, this.journal, this.runner);
  }

  // status は手元の状態を返す。読んで返すだけなので同期のまま(最後に確定した値が見える)。
  get status(): agent.Status {
    return this.journal.status;
  }

  get currentWork(): timeline.CurrentWork | undefined {
    return agent.isIdle(this.status) ? undefined : this.journal.currentWork;
  }

  // running は今のプロセスを返す。動いていなければ undefined。
  running(): Promise<Process | undefined> {
    return this.runner.running();
  }

  // isRetired は閉じている途中かを返す。読んだ値で断るかを決めるので、mu を通す。
  private isRetired(): Promise<boolean> {
    return this.journal.mu.run(async () => this.retired);
  }

  // requireReachable は、閉じている途中か、アーカイブしたタスクか、閉じたエージェントなら ConflictError を投げる。op を持って呼ぶ。
  private async requireReachable(signal?: AbortSignal): Promise<void> {
    // 閉じたエージェントは retire したままなので、理由の分かる文になるよう、保存した印を先に見る
    task.requireReachable((await this.journal.find(signal)).t, this.journal.id);
    if (await this.isRetired()) throw new ConflictError(errRetired);
  }

  // requireSendable は requireReachable に加えて、会話の AI がオフなら ConflictError を投げる。op を持って呼ぶ。
  private async requireSendable(signal?: AbortSignal): Promise<void> {
    await this.requireReachable(signal);
    await this.requireEnabled(signal);
  }

  private async requireEnabled(signal?: AbortSignal): Promise<void> {
    const { a } = await this.journal.find(signal);
    (await this.deps.settings.load(signal)).ai.requireEnabled(a.choice.ai);
  }

  // exclusively は、起動と送信に重ならないように fn を流す。fn の中で、op を取る操作を待たない。
  exclusively<T>(fn: () => Promise<T>): Promise<T> {
    return this.op.run(fn);
  }

  // send は利用者のメッセージを保存して送る。プロセスがなければ、セッション ID があれば再開する形で起動する。
  // 起動できなければ保存しない(画面の入力欄に文が残るので、送り直すと会話に 2 つ並ぶ)。
  // 溜まっているメッセージがあれば、先に流してから送る。
  send(text: string, attachments: readonly attachment.Attachment[], signal?: AbortSignal): Promise<void> {
    return this.op.run(async () => {
      await this.requireSendable(signal);
      const p = await this.courier.startAndFlush(signal);
      const ev: timeline.MessageEvent = {
        kind: "message",
        at: this.deps.now(),
        role: "user",
        text,
        messageID: this.deps.newMessageID(),
        attachments,
      };
      await this.journal.record(ev, signal);
      await this.runner.advance();
      await this.runner.submit(p, ev, ev.messageID);
    });
  }

  // receive は別の PC から届いた文を、send と同じように起動して記録し、送る。
  // admit は起動の前(受け付けない文で起こさないため)と、記録の直前に呼ぶ。
  // 記録できたあとと、残ったか分からないときは投げずに返す(投げると、送った側が「届いていない」と読む)。
  // 記録の直前で断るときは、この呼び出しで起こして使わなかったプロセスを止める(渡すものが無いと作業中のままになる)。
  receive(m: Incoming, signal?: AbortSignal): Promise<Received> {
    const { id, mu } = this.journal;
    return this.op.run(async (): Promise<Received> => {
      await this.requireSendable(signal);
      m.admit("start");
      const wasStopped = (await this.runner.running()) === undefined;
      const p = await this.courier.startAndFlush(signal);
      const messageID = this.deps.newMessageID();
      const ev: timeline.MessageEvent = {
        kind: "message",
        at: this.deps.now(),
        role: "user",
        text: m.text,
        messageID,
        via: m.via,
      };
      const saved = await mu.run(async () => {
        // ここから記録の呼び出しまで、await を挟まない
        try {
          m.admit("record");
        } catch (err) {
          return { refusal: err };
        }
        try {
          await this.journal.recordLocked(ev, signal);
          return "saved";
        } catch (err) {
          // 書き込みはエラーでも行が残ることがあるので、読み直して確かめる
          let evs: readonly timeline.Event[];
          try {
            evs = await this.deps.timeline.list(id, signal);
          } catch {
            return "unknown";
          }
          if (!evs.some((e) => e.kind === "message" && e.messageID === messageID)) {
            // 元のエラーの種類で断り方が決まらないように、包む
            throw new Error("会話の記録を保存できません", { cause: err });
          }
          this.journal.publishLocked(ev);
          return "left";
        }
      });
      if (typeof saved === "object") {
        if (wasStopped) await this.stopUnused(p);
        throw saved.refusal;
      }
      if (saved === "unknown") return { kind: "unconfirmed", messageID };
      // エラーのあとに残っていた文は、画面に出すだけにする
      if (saved === "left") return { kind: "recorded" };
      try {
        await this.runner.advance();
        await this.runner.submit(p, ev, messageID);
      } catch (err) {
        // エラーの文は届いた文を持ちうるので、種類だけを残す
        console.error("別の PC から届いた文をエージェントに渡せません", {
          agent: id.toString(),
          err: err instanceof Error ? err.name : typeof err,
        });
        return { kind: "recorded" };
      }
      return { kind: "accepted" };
    });
  }

  // stopUnused は、p に何も渡しておらず、待っている操作も無ければ止める。op を持って呼ぶ。
  // 待ちは送信かを区別しない。止め終わるまで op を持つので、あとから来た送信は、止まってから起動し直す。
  // 待ちがあれば、again のときだけ、同じ確かめを op の後ろに 1 つ積む(待っていた操作が何も渡さないと、作業中のままになる)。
  // 呼び出し元は op を持っているので、積んだ確かめは待たない。
  // 確かめ直しは 1 回だけで、そのときにも待ちがあれば残す。
  // 止められなくても投げない(呼び出し元は断った理由を返す)。
  private async stopUnused(p: Process, again = true): Promise<void> {
    const untouched = await this.journal.mu.run(async () => this.runner.isUntouched(p));
    if (!untouched) return;
    if (this.op.waiting > 0) {
      if (again) void this.op.run(() => this.stopUnused(p, false));
      return;
    }
    try {
      await this.runner.stop();
    } catch (err) {
      console.error("使わなかったエージェントを止められません", {
        agent: this.journal.id.toString(),
        err: err instanceof Error ? err.name : typeof err,
      });
    }
  }

  // hasMessage は記録に messageID の発言があるかを返す。記録を読めなければ投げる。
  hasMessage(messageID: string, signal?: AbortSignal): Promise<boolean> {
    return this.journal.mu.run(async () =>
      (await this.deps.timeline.list(this.journal.id, signal)).some(
        (e) => e.kind === "message" && e.messageID === messageID,
      ),
    );
  }

  // rewrite は利用者の発言を書き直し、その発言の直前までの記憶でやり直す。本体は rewrite.ts。
  rewrite(input: rewriteImpl.RewriteInput, signal?: AbortSignal): Promise<rewriteImpl.Rewritten> {
    return this.op.run(async () => {
      if (await this.isRetired()) throw new ConflictError(errRewriteRetired);
      await this.requireEnabled(signal);
      const { deps, journal, runner, courier } = this;
      return rewriteImpl.rewrite({ deps, journal, runner, courier }, input, signal);
    });
  }

  // deliver は利用者以外(リードや別のエージェント)からのメッセージを自分の時系列に記録し、溜め置きに積む。
  // 読まれたかを応答から見分けられるよう、記録に ID を付ける。アプリからの文には付けない(ID があると、会話に出ない知らせになる)。
  // 動いていなければ再開する形で起動し、溜まっている分を先頭から流す。
  // 閉じている途中なら、記録も溜め置きもせずに断る。溜めたあとで起動か送信に失敗したら、QueuedError で包んで投げる(溜めた分は次に起動したときに流れるので、送った側は送り直さない)。
  deliver(ev: timeline.MessageEvent, signal?: AbortSignal): Promise<void> {
    const { id } = this.journal;
    const sent = timeline.isReceived(ev) ? { ...ev, messageID: this.deps.newMessageID() } : ev;
    return this.op.run(async () => {
      // タスクにいないエージェントと、動かさないエージェントの記録を作らないよう、宛先を確かめる
      await this.requireSendable(signal);
      await this.journal.record(sent, signal);
      await this.deps.outbox.push(id, sent, signal);
      try {
        await this.courier.startAndFlush(signal);
      } catch (err) {
        throw new QueuedError({ cause: err });
      }
    });
  }

  // enqueue は deliver と同じく ev を自分の時系列に記録して溜め置きに積むが、起動も送信もしない
  // (停止中のエージェントを起こさずに知らせを残すため)。溜めた分は、次に起動したとき、それまでに溜まっていた分に続けて、
  // 新しく送るメッセージより先に流れる。閉じている途中なら、記録も溜め置きもせずに断る。
  // 止まっている相手にだけ使う。動いている相手だと、記録した位置と届いた時点がずれ、発言の書き直しで読まれたと誤って判定される。
  enqueue(ev: timeline.MessageEvent, signal?: AbortSignal): Promise<void> {
    return this.op.run(async () => {
      // タスクにいないエージェントと、動かさないエージェントの記録を作らないよう、宛先を確かめる
      await this.requireReachable(signal);
      await this.journal.record(ev, signal);
      await this.deps.outbox.push(this.journal.id, ev, signal);
    });
  }

  // notify は、自動で選んだ AI の知らせを会話に残す。エージェントには送らない。閉じている途中なら何もしない。
  // op は取らない(リードの道具の呼び出しから呼ぶので、op を持って止めるのを待つ stop と止め合う)。
  notify(text: string): Promise<void> {
    return this.journal.mu.run(async () => {
      if (this.retired) return;
      await this.journal.recordLocked(timeline.autoNotice(this.deps.now(), this.deps.newMessageID(), text));
    });
  }

  // appliedModel は、choice で動くときに実際に使うモデルとエフォートを返す。動いていれば取り直してから、
  // 記録の中から選ぶ(model.appliedOf)。記録が無いか読めないときは undefined。
  async appliedModel(choice: model.Choice, signal?: AbortSignal): Promise<model.Applied | undefined> {
    const { id } = this.journal;
    const p = await this.runner.running();
    if (p !== undefined) await this.runner.watchApplied(p);
    try {
      return model.appliedOf(await this.deps.applied.list(signal), id, choice);
    } catch (err) {
      console.warn("実際のモデルとエフォートの記録を読めません", { agent: id.toString(), err: errorText(err) });
      return undefined;
    }
  }

  // commands は入力欄の「/」の候補にするコマンドの一覧を返す。自分のプロセスから届いた一覧があればそれを、
  // 無ければ自分の AI の最後に取れた一覧を、使えるものだけにして返す。最後の一覧を読めないときと、
  // タスクを閉じてエージェントが消えたときはログに残して空として扱う。
  async commands(signal?: AbortSignal): Promise<readonly command.Command[]> {
    const own = this.runner.ownCommands();
    let last: readonly command.Command[] = [];
    try {
      const { a } = await this.journal.find(signal);
      last = await this.deps.commands.last(a.choice.ai, signal);
    } catch (err) {
      console.warn("最後のコマンドの一覧を読めません", { agent: this.journal.id.toString(), err: errorText(err) });
    }
    return command.usable(command.prefer(own, last));
  }

  // activities はいま動いているサブエージェントとプロセスを返す。
  activities(): readonly activity.Activity[] {
    return this.runner.activities();
  }

  // contextUsage はコンテキストの使用率を返す。動いていれば問い合わせ、取れたら覚えて保存し、返す。
  // 動いていないか取れなければ、最後に取れた値を返す。手元に無ければ(起動し直した直後)、保存した値を読んで覚える。
  // 一度も取れていなければ undefined。閉じている途中(retire のあと)に取れた値は覚えも保存もしない。
  // 保存に失敗しても取れた値を返し、保存した値を読めなければ undefined にする
  // (どちらもログに残す。使用率のために画面を止めない)。
  // 問い合わせは mu の外で待つ。覚えるのと保存は mu の中で並べる(保存の順が覚えた順とずれないように)。
  async contextUsage(signal?: AbortSignal): Promise<usage.Context | undefined> {
    const p = await this.runner.running();
    const got: usage.Context | undefined = await p?.contextUsage();
    return this.journal.mu.run(async () => {
      // 閉じている途中なら、消したあとにファイルを作り直さないよう、覚えも保存もしない
      if (got !== undefined && !this.retired) {
        this.context = got;
        await this.saveContextLocked(got);
      } else if (this.context === undefined) {
        this.context = await this.lastContextLocked(signal);
      }
      return this.context;
    });
  }

  // saveContextLocked は取れた値を保存する。失敗はログに残すだけにする。mu を持って呼ぶ。
  private async saveContextLocked(c: usage.Context): Promise<void> {
    const { id } = this.journal;
    try {
      await this.deps.contexts.save(id, c);
    } catch (err) {
      console.error("コンテキストの使用率を保存できません", { agent: id.toString(), err: errorText(err) });
    }
  }

  // lastContextLocked は保存した値を読む。読めなければログに残して undefined。mu を持って呼ぶ。
  private async lastContextLocked(signal?: AbortSignal): Promise<usage.Context | undefined> {
    const { id } = this.journal;
    try {
      return await this.deps.contexts.last(id, signal);
    } catch (err) {
      console.warn("保存したコンテキストの使用率を読めません", { agent: id.toString(), err: errorText(err) });
      return undefined;
    }
  }

  // refreshSandbox は動いているプロセスに、いまのタスクで組み直したサンドボックスの範囲を送る(エージェントやリポが増えたとき)。
  // プロセスが無いか閉じている途中か、範囲が無ければ何もしない。組めないか送れないときはログに残すだけで、投げない
  // (範囲のために、呼び出し元の道具の結果を変えない)。
  // 並べて呼んでも、あとから組んだ範囲があとに届くよう sandbox で並べる。プロセスは mu で取り、組むのと送るのは mu の外で待つ。
  refreshSandbox(signal?: AbortSignal): Promise<void> {
    return this.sandbox.run(async () => {
      const p = await this.journal.mu.run(async () => (this.retired ? undefined : this.runner.current()));
      if (p === undefined) return;
      try {
        const { t, a } = await this.journal.find(signal);
        const opts = await this.deps.spec(t, a, signal);
        if (opts.sandbox === undefined) return;
        await p.applySandbox(opts.sandbox);
      } catch (err) {
        console.error("サンドボックスの範囲を送り直せません", {
          agent: this.journal.id.toString(),
          err: errorText(err),
        });
      }
    });
  }

  // interrupt は今のターンを中断する。プロセスがなければ何もしない。
  interrupt(): Promise<void> {
    return this.op.run(async () => {
      const p = await this.runner.running();
      if (p === undefined) return;
      await p.interrupt();
    });
  }

  // respondPermission は待っている許可確認に返事をし、その結果を保存する。待っていない ID は NotFoundError。
  respondPermission(requestID: string, allow: boolean, signal?: AbortSignal): Promise<void> {
    return this.op.run(async () => {
      const { req, p } = await this.runner.waiting(requestID);
      await p.respondPermission(requestID, allow, req.input, timeline.denyMessage(req.toolName));
      const outcome = allow ? "allow" : "deny";
      await this.runner.resolve(
        {
          kind: "permission_resolved",
          at: this.deps.now(),
          requestID,
          outcome,
        },
        signal,
      );
    });
  }

  // answerQuestion は待っている質問(AskUserQuestion)に答える。answers は質問の文 → 答え。
  // 元の入力に answers を足して許可として返し、答えと一緒に保存する。
  // 待っていない ID は NotFoundError、質問でない確認や答えの足りないときは ValidationError(どちらも何も送らない)。
  answerQuestion(requestID: string, answers: ReadonlyMap<string, string>, signal?: AbortSignal): Promise<void> {
    return this.op.run(async () => {
      const { req, p } = await this.runner.waiting(requestID);
      const input = timeline.answeredInput(req.toolName, req.input, answers);
      await p.respondPermission(requestID, true, input, "");
      await this.runner.resolve(
        {
          kind: "permission_resolved",
          at: this.deps.now(),
          requestID,
          outcome: "allow",
          answers: new Map(answers),
        },
        signal,
      );
    });
  }

  // stop はプロセスを止め、記録を読み終えるまで待つ。プロセスがなければ何もしない。
  stop(): Promise<void> {
    return this.op.run(() => this.runner.stop());
  }

  // stopAI は ai で動いていれば stop と同じことをする。
  stopAI(ai: model.AI): Promise<void> {
    return this.op.run(async () => {
      if ((await this.runner.runningAI()) === ai) await this.runner.stop();
    });
  }

  // kill は動いているプロセスを、子孫ごとすぐに止める。同期で、止まるのを待たない。op も mu も取らない(Manager の killAll)。
  kill(): void {
    this.runner.current()?.kill();
  }

  // retire はプロセスを止め、以後の send・deliver を ConflictError で断る(タスクを閉じる途中に、起こさないため)。
  // 止めるのに失敗しても断ったままにする。閉じるのをやめるときは reinstate で戻す。
  retire(): Promise<void> {
    return this.op.run(async () => {
      await this.journal.mu.run(async () => {
        this.retired = true;
      });
      await this.runner.stop();
    });
  }

  // retireIdle は手が空いている(待機中か停止中)ときだけ retire と同じことをして true を返す。作業中か返事待ちなら何もせずに false を返す。
  // 送信は op の中で状態を作業中に進めるので、見てから止めるまでに新しい作業は始まらない。
  retireIdle(): Promise<boolean> {
    return this.op.run(async () => {
      const idle = await this.journal.mu.run(async () => {
        if (!agent.isIdle(this.journal.status)) return false;
        this.retired = true;
        return true;
      });
      if (idle) await this.runner.stop();
      return idle;
    });
  }

  // reinstate は retire で断っていたのをやめる。失敗しない(reject しない)。
  // op は起動と停止を挟んで持たれるので、空くのを待つ Promise を返す。
  reinstate(): Promise<void> {
    return this.op.run(() =>
      this.journal.mu.run(async () => {
        this.retired = false;
      }),
    );
  }

  // timeline は記録を画面の項目に組む。いま待っている許可確認は pending、それ以外の未解決は expired になる。
  // リードの会話は、エージェントとのやり取りを作業の行にして組む(timeline.buildLead)。
  // タスクを閉じて消えたエージェントは、記録も消えているので空を返す(閉じた直後の取り直しでエラーを出さない)。
  async timeline(signal?: AbortSignal): Promise<readonly timeline.Item[]> {
    let a: agent.Member;
    try {
      ({ a } = await this.journal.find(signal));
    } catch (err) {
      if (err instanceof NotFoundError) return [];
      throw err;
    }
    const build = a.role === "lead" ? timeline.buildLead : timeline.build;
    const s = a.session();
    // 記録と待ちの一覧を同じ時点で見る(mu の中で保存と待ちの出し入れをしているので)
    return this.journal.mu.run(async () => {
      const evs = await this.deps.timeline.list(this.journal.id, signal);
      const points = timeline.rewritable(evs, s?.toString() ?? "");
      return build(evs, (requestID) => this.runner.isPending(requestID), new Set(points.keys()));
    });
  }

  // restartLost は、セッションの記録が消えていて終わったエージェントを、新しいセッションで始め直す。
  // 閉じている途中、アプリの終了中、AI がオフなら起こさない(溜めた分は、次に起動したときに流れる)。
  // Runner の exited から投げっぱなしにされる。op を取る(stop が待つのは pump の終わりだけなので詰まらない)。
  private restartLost(): Promise<void> {
    const { id } = this.journal;
    return this.op.run(async () => {
      // 閉じている途中のタスクには、消す記録を増やさない。閉じるのをやめたら、次に送ったときに始め直す
      if (await this.isRetired()) return;
      try {
        await this.courier.requeueLost();
        if (this.host.isClosing()) return;
        await this.requireEnabled();
        await this.courier.startAndFlush();
        return;
      } catch (err) {
        // NotFoundError は、そのあいだにタスクが閉じられたとき
        if (err instanceof NotFoundError) return;
        console.error("消えたセッションを始め直せません", { agent: id.toString(), err: errorText(err) });
      }
      const ev: timeline.ErrorEvent = {
        kind: "error",
        at: this.deps.now(),
        text: "新しい会話を開始できませんでした。次に送信したときに、続きから届けます。",
      };
      try {
        await this.journal.record(ev);
      } catch (err) {
        console.error("始め直せなかったことを保存できません", { agent: id.toString(), err: errorText(err) });
      }
    });
  }
}
