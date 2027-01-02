// 起動した codex app-server の 1 つの会話。
// 利用者の文を順に送り、届いた知らせを時系列の記録に写して流す。
import { randomUUID } from "node:crypto";
import { access, constants } from "node:fs/promises";
import type { Ask, Process, StartOptions } from "../../../app/session/cli";
import type * as activity from "../../../domain/activity/activity";
import type * as attachment from "../../../domain/attachment/attachment";
import * as command from "../../../domain/command/command";
import { ConflictError, errorText } from "../../../domain/errors";
import type * as fspath from "../../../domain/fspath/fspath";
import type * as model from "../../../domain/model/model";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import type * as timeline from "../../../domain/timeline/timeline";
import type * as usage from "../../../domain/usage/usage";
import { Channel } from "../channel";
import { ActivityTracker } from "./activity";
import { arr, type Obj, obj, str } from "./json";
import { idleStopMs, type Launched } from "./launch";
import { type Approval, appliedOf, approvalOf, type CatalogModel, contextOf, Transcript, turnEnd } from "./protocol";
import { type AppServer, refusal, type RequestID, RpcError, ServerError, shownReason } from "./server";
import { listModels, listSkills, readPlan, resumeThread, rewindTo, type Skill, startThread } from "./thread";
import { callTool, recordName, toolResponse } from "./tools";

// モデルの切り替えの返事を待つ上限(ミリ秒)。
const applyTimeoutMs = 5000;
// 会話を圧縮するコマンドの名前。
const compactName = "compact";

const errScope = "サンドボックスの範囲を変えられません";
const errNoRecord = "会話の記録が見つかりません";

// Launcher は、サンドボックスの範囲を scope にして守りを掛けた app-server を起こす。onSpawn には起こしたものを渡す。
export type Launcher = (
  scope: sandbox.Scope | undefined,
  onSpawn: (s: AppServer) => void,
  signal?: AbortSignal,
) => Promise<Launched>;

// 送るもの。compact は会話の圧縮。
type Outgoing = { readonly kind: "message"; readonly id: string; readonly input: readonly Obj[] } | { kind: "compact" };

// 返事を待っている許可確認。settle に答えを渡す。答えの要らなくなったものは expire で片づける。
type Waiting = {
  readonly turnID: string;
  readonly itemID: string;
  readonly rpcID: RequestID | undefined; // app-server の要求の番号。道具が自分で求めた確認には無い
  settle(allow: boolean, input: unknown): void;
  expire(): void;
};

// commandsOf は入力欄の「/」の候補。スキルと、アプリが読み替える /compact。
export function commandsOf(skills: readonly Skill[]): command.Command[] {
  return [
    ...skills.map((s) => new command.Command({ name: s.name, description: s.description, argumentHint: "" })),
    new command.Command({ name: compactName, description: "会話を要約して短くします", argumentHint: "" }),
  ];
}

// targetOf は切り替える先の文。「既定」のものは書かない。
function targetOf({ model: id, effort }: model.Choice): string {
  if (id === undefined) return effort === "" ? "モデルを" : `エフォートを ${effort} に`;
  return `モデルを ${id.toString()}${effort === "" ? " " : `（エフォートは ${effort}）`}に`;
}

// CodexProcess は 1 つの会話を動かす。サンドボックスの範囲が変わると app-server を起こし直すので、
// 相手の app-server は途中で替わる。替わる前のものから届いたものは読まない。
export class CodexProcess implements Process {
  readonly ai = "openai" as const;
  readonly #opts: StartOptions;
  readonly #launch: Launcher;
  readonly #events = new Channel<timeline.Event>();
  readonly #transcript = new Transcript();
  readonly #activities = new ActivityTracker();
  #onActivities: () => void = () => {};
  readonly #finished = Promise.withResolvers<void>();

  #current: Launched;
  #starting: AppServer | undefined; // 起こし直している途中の app-server
  #stopped = false; // 自分で止めたか(止めたあとは error を出さない)
  #isLost = false; // 再開する会話の記録が残っていなかったか

  #threadID = "";
  #hasTurn: boolean; // 会話が保存されているか(最初の発言までは保存されず、再開できない)
  #rewindBefore: string | undefined; // 次に送る前に、このターンから後を消す
  #choice: model.Choice;
  #scope: sandbox.Scope | undefined; // いまの app-server に掛けた範囲
  #nextScope: sandbox.Scope | undefined; // 次のターンの前に掛け直す範囲

  #turn = ""; // 動いているターンの ID。無ければ空
  readonly #ended = new Set<string>(); // 終わったターンの ID。turn/start の返事より先に終わりが届くことがある
  #compacting = false; // 圧縮を頼んでから、そのターンが終わるまで
  #interrupts = false; // ターンが始まったらすぐ中断するか
  #waiting: Outgoing[] = []; // まだ渡していない発言
  readonly #unread = new Map<string, Outgoing>(); // 作業の途中で渡して、まだ読まれていない発言
  #sending: Promise<void> = Promise.resolve();

  readonly #asks = new Map<string, Waiting>(); // 記録での許可確認の ID → 待ち
  readonly #calls = new Map<RequestID, { readonly turnID: string; readonly abort: AbortController }>(); // 動いている道具
  readonly #items = new Map<string, Obj>(); // 終わっていないパッチ。許可確認に変更の中身を添える
  #settings: { readonly model: string; readonly effort: unknown } = { model: "", effort: undefined };
  #context: usage.Context | undefined;
  #skills: Promise<Skill[] | undefined> = Promise.resolve(undefined);
  #models: Promise<CatalogModel[] | undefined> = Promise.resolve(undefined);

  private constructor(opts: StartOptions, launch: Launcher, launched: Launched) {
    this.#opts = opts;
    this.#launch = launch;
    this.#current = launched;
    this.#choice = opts.choice;
    this.#scope = opts.sandbox;
    this.#hasTurn = opts.resume !== undefined;
  }

  // open は app-server を起こし、会話を始めるか続きから開く。失敗したら止めてから投げる。
  // 再開する会話の記録が無いときは投げず、最初の発言で session_lost を流して終わる(アプリがその発言を新しい会話で送り直す)。
  static async open(opts: StartOptions, launch: Launcher, signal?: AbortSignal): Promise<CodexProcess> {
    const launched = await launch(opts.sandbox, () => {}, signal);
    const p = new CodexProcess(opts, launch, launched);
    const kill = () => launched.server.kill();
    signal?.addEventListener("abort", kill, { once: true });
    try {
      p.#watch(launched);
      await p.#openThread(opts.resume?.toString());
      if (!p.#isLost && opts.resume !== undefined && opts.resumeAt !== "") {
        const to = await rewindTo(launched.server, p.#threadID, opts.resumeAt);
        p.#rewindBefore = to?.before;
        p.#isLost = to === undefined;
      }
      signal?.throwIfAborted();
    } catch (e) {
      await p.stop(0);
      signal?.throwIfAborted();
      throw e;
    } finally {
      signal?.removeEventListener("abort", kill);
    }
    const ask = <T>(what: string, f: Promise<T>) =>
      f.catch((e: unknown) => {
        if (!p.#stopped) console.warn(`Codex の${what}を取れません`, { err: errorText(e) });
        return undefined;
      });
    p.#skills = ask("スキルの一覧", listSkills(launched.server, opts.cwd.toString()));
    p.#models = ask("モデルの一覧", listModels(launched.server));
    return p;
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

  async commands(): Promise<command.Command[] | undefined> {
    const skills = await this.#skills;
    return skills === undefined ? undefined : commandsOf(skills);
  }

  async models(): Promise<model.Model[] | undefined> {
    return (await this.#models)?.map((m) => m.model);
  }

  async applied(): Promise<model.Applied | undefined> {
    const list = (await this.#models) ?? [];
    return appliedOf(this.#settings.model, this.#settings.effort, list);
  }

  async planUsage(): Promise<usage.Plan | undefined> {
    const { server } = this.#current;
    try {
      return await readPlan(server);
    } catch (e) {
      if (!this.#stopped && !server.ended) console.warn("Codex の使用率を取れません", { err: errorText(e) });
      return undefined;
    }
  }

  // contextUsage は最後に届いた使用量を返す(問い合わせる要求は無い)。
  contextUsage(): Promise<usage.Context | undefined> {
    return Promise.resolve(this.#context);
  }

  // applySandbox は範囲を覚えるだけで返る。codex は動いている会話の範囲を替えられないので、次のターンを始める前に、
  // app-server を新しい範囲で起こし直して会話を続ける(作業中のターンには効かない)。起こし直すと、裏で動いているコマンドも止まる。
  applySandbox(scope: sandbox.Scope): Promise<void> {
    if (this.#scope !== undefined) this.#nextScope = sameScope(this.#scope, scope) ? undefined : scope;
    return Promise.resolve();
  }

  async applyChoice(choice: model.Choice): Promise<void> {
    try {
      await this.#current.server.request(
        "thread/settings/update",
        {
          threadId: this.#threadID,
          ...(choice.model === undefined ? {} : { model: choice.model.toString() }),
          ...(choice.effort === "" ? {} : { effort: choice.effort }),
        },
        applyTimeoutMs,
      );
    } catch (cause) {
      const advice = cause instanceof RpcError ? "別のモデルかエフォートを選んでください。" : "";
      throw refusal(`${targetOf(choice)}切り替えられません`, cause, advice);
    }
    this.#choice = choice;
    this.#settings = {
      model: choice.model?.toString() ?? this.#settings.model,
      effort: choice.effort === "" ? this.#settings.effort : choice.effort,
    };
  }

  // sendUser は作業中ならそのターンに渡し、そうでなければ新しいターンを始める。
  // 圧縮の途中などで今は渡せないものは、ターンが終わってから渡す(待たずに返る)。
  // 渡せなければ ConflictError。codex の出した文は入れない(溜めた発言なら、送った側の記録にも残るため)。
  async sendUser(
    text: string,
    images: readonly attachment.Attachment[],
    messageID: string,
    recordID = "",
  ): Promise<void> {
    if (this.#isLost) {
      this.#events.push({ kind: "session_lost", at: new Date() });
      void this.stop(idleStopMs);
      return;
    }
    const m = await this.#outgoing(text, images, messageID === "" ? randomUUID() : messageID);
    if (this.#stopped || this.#current.server.ended) throw new Error("codex に送れません: プロセスは終わっています");
    if (m.kind === "message" && recordID !== "") this.#transcript.sent(m.id, recordID);
    this.#waiting.push(m);
    try {
      await this.#deliver();
    } catch (e) {
      this.#waiting = this.#waiting.filter((w) => w !== m);
      if (e instanceof ConflictError) throw e;
      throw refusal("メッセージを送れません", e);
    }
  }

  async interrupt(): Promise<void> {
    if (this.#current.server.ended) throw new Error("codex に送れません: プロセスは終わっています");
    if (this.#turn === "") {
      // 始まりの知らせがまだのターンは、始まってから中断する
      this.#interrupts = this.#compacting || this.#waiting.length > 0;
      return;
    }
    this.#sendInterrupt();
  }

  // respondPermission は待っている許可確認に答える。取り下げられたか知らない requestID には何もしない。
  // codex には拒否の理由を渡せないので、denyMessage は使わない。
  async respondPermission(requestID: string, allow: boolean, input: unknown, _denyMessage: string): Promise<void> {
    this.#asks.get(requestID)?.settle(allow, input);
  }

  async stop(timeoutMs: number): Promise<void> {
    this.#stopped = true;
    this.#starting?.kill();
    if (this.#turn !== "") this.#sendInterrupt();
    await this.#current.server.stop(timeoutMs);
    await this.#finished.promise;
  }

  kill(): void {
    this.#stopped = true;
    this.#starting?.kill();
    this.#current.server.kill();
  }

  // openThread は今の app-server で会話を開く。id が無ければ新しく始める。
  async #openThread(id: string | undefined): Promise<void> {
    const { server, profile } = this.#current;
    // 再開の返事より先に届く使用量の知らせを、この会話のものとして読む
    this.#threadID = id ?? "";
    const res =
      id === undefined
        ? await startThread(server, this.#opts, this.#choice, profile)
        : await resumeThread(server, id, this.#opts, this.#choice, profile);
    if (res === undefined) {
      this.#isLost = true;
      return;
    }
    this.#threadID = str(obj(res["thread"])["id"]);
    this.#settings = { model: str(res["model"]), effort: res["reasoningEffort"] };
  }

  // watch は l から届くものを読み始め、l が終わったら会話を終える。
  #watch(l: Launched): void {
    const isCurrent = () => this.#current === l;
    l.server.listen({
      notify: (method, params) => {
        if (isCurrent()) this.#notified(method, params);
      },
      ask: (id, method, params) => {
        if (isCurrent()) this.#asked(l.server, id, method, params);
      },
    });
    // サブエージェントの道具は記録にしない(ほかの道具と同じ)
    l.onDenied((d) => {
      if (!isCurrent() || d.turnID !== this.#turn) return;
      for (const ev of this.#transcript.denied(d)) this.#events.push(ev);
    });
    void l.closed.then(() => {
      if (isCurrent()) this.#finish();
    });
  }

  #finish(): void {
    for (const c of this.#calls.values()) c.abort.abort();
    this.#calls.clear();
    const asks = [...this.#asks.values()];
    this.#asks.clear();
    for (const a of asks) a.expire();
    this.#activities.clear();
    if (!this.#stopped) {
      const err = this.#current.server.endError();
      console.error("Codex が途中で終わりました", { err: err.message });
      this.#events.push({ kind: "error", at: new Date(), text: shownReason(err) });
    }
    this.#events.close();
    this.#finished.resolve();
  }

  // outgoing は文を codex に渡す形にする。「/名前」は、スキルならその指定を添え、compact なら圧縮にする。
  async #outgoing(text: string, images: readonly attachment.Attachment[], id: string): Promise<Outgoing> {
    const [, name = "", rest = ""] = /^\/(\S+)([\s\S]*)$/.exec(text) ?? [];
    if (name === compactName) return { kind: "compact" };
    const skill = name === "" ? undefined : (await this.#skills)?.find((s) => s.name === name);
    const input: Obj[] = [];
    for (const f of images) {
      const path = f.path.toString();
      try {
        await access(path, constants.R_OK);
        input.push({ type: "localImage", path });
      } catch (e) {
        console.warn("添付の画像を読めないので、文だけを送ります", { path, err: errorText(e) });
      }
    }
    input.push({ type: "text", text: skill === undefined ? text : `$${skill.name}${rest}`, text_elements: [] });
    if (skill !== undefined) input.push({ type: "skill", name: skill.name, path: skill.path });
    return { kind: "message", id, input };
  }

  // deliver は待っている発言を、前の deliver が終わってから順に渡す。渡せなければ投げ、渡せなかったものは待ちに残す。
  #deliver(): Promise<void> {
    const run = this.#sending.then(() => this.#deliverAll());
    this.#sending = run.catch(() => {
      // 始まらなかったターンの中断を、次のターンに持ち越さない
      this.#interrupts = false;
    });
    return run;
  }

  async #deliverAll(): Promise<void> {
    for (;;) {
      const next = this.#waiting[0];
      if (next === undefined) return;
      if (this.#turn !== "" || this.#compacting) {
        // 圧縮のターンには渡せず、ターンの途中で圧縮はできない。ターンが終わったらまた呼ばれる
        if (this.#compacting || next.kind === "compact" || !(await this.#steer(next))) return;
      } else {
        await this.#prepareTurn();
        await this.#begin(next);
      }
    }
  }

  // steer は動いているターンに発言を渡す。渡せなければ待ちに戻し、ターンがまだ動いていれば false。
  async #steer(m: Outgoing & { kind: "message" }): Promise<boolean> {
    const turn = this.#turn;
    this.#waiting.shift();
    this.#unread.set(m.id, m);
    try {
      await this.#current.server.request("turn/steer", {
        threadId: this.#threadID,
        clientUserMessageId: m.id,
        input: m.input,
        expectedTurnId: turn,
      });
      return true;
    } catch (e) {
      // 待つあいだにターンが終わっていれば、turnEnded が待ちに戻している
      if (this.#unread.delete(m.id)) this.#waiting.unshift(m);
      if (!(e instanceof RpcError)) throw e;
      return this.#turn !== turn;
    }
  }

  // begin は新しいターンを始める。
  async #begin(m: Outgoing): Promise<void> {
    const { server } = this.#current;
    const threadId = this.#threadID;
    switch (m.kind) {
      case "compact":
        // 返事は受け付けただけで、ターンは後から始まる
        this.#compacting = true;
        try {
          await server.request("thread/compact/start", { threadId });
        } catch (e) {
          this.#compacting = false;
          throw e;
        }
        break;
      case "message": {
        const res = await server.request("turn/start", { threadId, clientUserMessageId: m.id, input: m.input });
        this.#turnBegan(str(obj(res["turn"])["id"]));
        break;
      }
      default:
        m satisfies never;
    }
    this.#waiting = this.#waiting.filter((w) => w !== m);
  }

  // prepareTurn はターンを始める前に、覚えておいた範囲の変更と書き直しを済ませる。
  async #prepareTurn(): Promise<void> {
    if (this.#nextScope !== undefined) await this.#relaunch(this.#nextScope);
    if (this.#rewindBefore !== undefined) {
      await this.#current.server.request("thread/revert", {
        threadId: this.#threadID,
        beforeTurnId: this.#rewindBefore,
      });
      this.#rewindBefore = undefined;
    }
  }

  // relaunch は app-server を範囲 scope で起こし直し、会話を続きから開く。
  // 新しいものを起こせなければ、今のものを残して ConflictError(古い範囲のままでは送らない)。
  // 今のものを止めたあとに会話を開けなければ、理由を記録に残して終える。
  async #relaunch(scope: sandbox.Scope): Promise<void> {
    let next: Launched;
    try {
      next = await this.#launch(scope, (s) => {
        this.#starting = s;
        if (this.#stopped) s.kill();
      });
    } catch (cause) {
      throw refusal(errScope, cause);
    } finally {
      this.#starting = undefined;
    }
    if (this.#stopped) {
      await next.server.stop(0);
      await next.closed;
      throw new Error("codex に送れません: プロセスは終わっています");
    }
    const old = this.#current;
    this.#current = next;
    this.#scope = scope;
    if (this.#nextScope === scope) this.#nextScope = undefined;
    // サブエージェントの確認が残っていても、相手が居なくなる
    for (const a of this.#asks.values()) a.expire();
    for (const c of this.#calls.values()) c.abort.abort();
    this.#activities.clear();
    this.#onActivities();
    try {
      // 会話の記録を書き終えてから開き直す
      await old.server.stop(idleStopMs);
      await old.closed;
      await this.#openThread(this.#hasTurn ? this.#threadID : undefined);
      if (this.#isLost) throw new ServerError(errNoRecord, errNoRecord);
    } catch (cause) {
      const err = refusal(errScope, cause);
      if (!this.#stopped) this.#events.push({ kind: "error", at: new Date(), text: err.message });
      this.#stopped = true;
      void next.server.stop(idleStopMs);
      this.#watch(next);
      throw err;
    }
    this.#watch(next);
  }

  #notified(method: string, params: Obj): void {
    const threadID = str(params["threadId"]);
    const isMain = threadID === this.#threadID;
    const turnID = str(params["turnId"]);
    const item = obj(params["item"]);
    switch (method) {
      case "turn/started":
        this.#activities.turnStarted(threadID, isMain);
        if (isMain) {
          this.#hasTurn = true;
          this.#turnBegan(str(obj(params["turn"])["id"]));
          this.#events.push({ kind: "session", at: new Date(), sessionID: threadID });
        }
        this.#onActivities();
        return;
      case "turn/completed":
        this.#turnEnded(threadID, isMain, obj(params["turn"]));
        return;
      case "item/started":
        if (item["type"] === "fileChange") this.#items.set(str(item["id"]), item);
        this.#activities.started(threadID, item);
        if (isMain) for (const ev of this.#transcript.started(turnID, item)) this.#events.push(ev);
        this.#onActivities();
        return;
      case "item/completed":
        this.#items.delete(str(item["id"]));
        this.#activities.completed(item);
        if (item["type"] === "userMessage") this.#unread.delete(str(item["clientId"]));
        if (isMain) for (const ev of this.#transcript.completed(turnID, item)) this.#events.push(ev);
        this.#onActivities();
        return;
      case "thread/tokenUsage/updated":
        if (isMain) this.#context = contextOf(params) ?? this.#context;
        return;
      case "thread/settings/updated": {
        const s = obj(params["threadSettings"]);
        if (isMain) this.#settings = { model: str(s["model"]), effort: s["effort"] };
        return;
      }
      case "serverRequest/resolved": {
        const id = params["requestId"];
        for (const a of this.#asks.values()) if (a.rpcID === id) a.expire();
        for (const [k, c] of this.#calls) if (k === id) c.abort.abort();
        return;
      }
    }
  }

  // turnBegan は本筋のターンが始まったことを覚える。turn/start の返事と知らせのどちらが先でもよい。
  #turnBegan(id: string): void {
    if (this.#ended.has(id)) return;
    this.#turn = id;
    if (this.#interrupts) this.#sendInterrupt();
    this.#interrupts = false;
  }

  // turnEnded は、ターンの終わりで答えの要らなくなった許可確認と道具を片づけ、残った発言を次のターンで渡す。
  #turnEnded(threadID: string, isMain: boolean, turn: Obj): void {
    const id = str(turn["id"]);
    for (const a of this.#asks.values()) if (a.turnID === id) a.expire();
    for (const c of this.#calls.values()) if (c.turnID === id) c.abort.abort();
    this.#activities.turnEnded(threadID, isMain);
    this.#onActivities();
    if (!isMain) return;
    this.#ended.add(id);
    this.#turn = "";
    this.#compacting = false;
    this.#interrupts = false;
    this.#events.push(turnEnd(threadID, turn));
    // 中断すると、途中で渡して読まれていない発言を codex が捨てる
    this.#waiting.unshift(...this.#unread.values());
    this.#unread.clear();
    if (this.#activities.hasBackground()) void this.#checkBackground();
    if (this.#waiting.length === 0) return;
    void this.#deliver().catch((e: unknown) => {
      if (this.#stopped || this.#current.server.ended) return;
      console.error("溜めたメッセージを Codex に送れません", { err: errorText(e) });
      const why = shownReason(e);
      const text = `送れなかったメッセージがあります。次に送信したときに届けます${why === "" ? "" : `: ${why}`}`;
      this.#events.push({ kind: "error", at: new Date(), text });
    });
  }

  // checkBackground は、裏で動いているとみなしたコマンドのうち、もう終わっているものを外す。
  async #checkBackground(): Promise<void> {
    const { server } = this.#current;
    try {
      const res = await server.request("thread/backgroundTerminals/list", { threadId: this.#threadID });
      this.#activities.keepOnly(new Set(arr(res["data"]).map((t) => str(obj(t)["itemId"]))));
      this.#onActivities();
    } catch (e) {
      if (!this.#stopped && !server.ended) {
        console.warn("裏で動いているコマンドを調べられません", { err: errorText(e) });
      }
    }
  }

  #sendInterrupt(): void {
    const { server } = this.#current;
    server.request("turn/interrupt", { threadId: this.#threadID, turnId: this.#turn }).catch((e: unknown) => {
      if (!this.#stopped && !server.ended) console.warn("codex に中断を送れません", { err: errorText(e) });
    });
  }

  #asked(server: AppServer, id: RequestID, method: string, params: Obj): void {
    if (method === "item/tool/call") {
      void this.#call(server, id, params);
      return;
    }
    const itemID = str(params["itemId"]);
    const approval = approvalOf(method, params, this.#items.get(itemID) ?? {});
    if (approval === undefined) {
      server.refuse(id, method);
      return;
    }
    if ("reply" in approval) {
      server.respond(id, approval.reply);
      return;
    }
    this.#ask(approval, { turnID: str(params["turnId"]), itemID, rpcID: id }, (allow, input) => {
      if (allow !== undefined) server.respond(id, approval.answer(allow, input));
    });
  }

  // ask は許可確認を記録に出し、答えを done に渡す。答える前に要らなくなったら、allow を undefined にして渡す。
  // 戻り値は、確認を取り下げる関数。
  #ask(
    a: Pick<Approval, "toolName" | "input">,
    of: Pick<Waiting, "turnID" | "itemID" | "rpcID">,
    done: (allow: boolean | undefined, input: unknown) => void,
  ): () => void {
    const requestID = randomUUID();
    const close = (allow: boolean | undefined, input: unknown) => {
      // 終わるとき(finish)は、先に待ちを空にしてあるので、期限切れの記録は出ない
      const isOpen = this.#asks.delete(requestID);
      if (isOpen && allow === undefined) {
        this.#events.push({ kind: "permission_resolved", at: new Date(), requestID, outcome: "expired" });
      }
      this.#activities.resume(of.itemID);
      this.#onActivities();
      done(allow, input);
    };
    const expire = () => close(undefined, undefined);
    this.#asks.set(requestID, { ...of, settle: close, expire });
    this.#activities.wait(of.itemID);
    this.#onActivities();
    this.#events.push({
      kind: "permission_request",
      at: new Date(),
      requestID,
      toolName: a.toolName,
      input: a.input,
    });
    return () => {
      if (this.#asks.has(requestID)) expire();
    };
  }

  // call は tsumugi の道具(ws_*)を動かして返事をする。ターンが終わるか、要求が取り下げられたら取り消す。
  async #call(server: AppServer, id: RequestID, params: Obj): Promise<void> {
    const name = str(params["tool"]);
    const of = { turnID: str(params["turnId"]), itemID: str(params["callId"]), rpcID: undefined };
    const abort = new AbortController();
    this.#calls.set(id, { turnID: of.turnID, abort });
    const ask: Ask = (input, signal = abort.signal) =>
      new Promise((resolve) => {
        if (signal.aborted) {
          resolve(false);
          return;
        }
        const withdraw = this.#ask({ toolName: recordName(name), input }, of, (allow) => {
          signal.removeEventListener("abort", withdraw);
          resolve(allow === true);
        });
        signal.addEventListener("abort", withdraw, { once: true });
      });
    const result = await callTool(this.#opts.tools, name, params["arguments"], abort.signal, ask);
    this.#calls.delete(id);
    if (!abort.signal.aborted) server.respond(id, toolResponse(result));
  }
}

// sameScope は a と b が同じ範囲か(並びの違いは別の範囲とみなす)。
function sameScope(a: sandbox.Scope, b: sandbox.Scope): boolean {
  const same = (x: readonly fspath.Abs[], y: readonly fspath.Abs[]) =>
    x.length === y.length && x.every((p, i) => y[i]?.equals(p) === true);
  return same(a.allowWrite, b.allowWrite) && same(a.denyWrite, b.denyWrite) && same(a.denyRead, b.denyRead);
}
