import {
  deleteSession,
  type Options,
  query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
// 使い捨ての試作: 発言の書き直し(途中までの記録で再開)が、本物の claude で効くかを確かめる。
// 利用者の利用枠を少し使う(モデルは haiku)。流し方:
//   cd backend && bun scripts/claude-rewind-spike.ts
// 作業場所は一時ディレクトリで、終わったら消す。再開にセッションの記録が要るので ~/.claude/projects に書かせ、
// このスクリプトが作ったセッションだけを、終わりに SDK の deleteSession で消す。
import { randomUUID, type UUID } from "node:crypto";
import { lookPath, message } from "../src/infra/proc/proc";
import { cleanEnv, realTempDir, removeTemps } from "./claude-common";

const turnTimeout = 120_000;
const ask =
  "これまでに私が教えた合言葉を、覚えているだけ全部、読点で区切って答えてください。合言葉だけを書いてください。";
const teach = (w: string) => `合言葉を 1 つ教えます: ${w}。覚えて、OK とだけ答えてください。`;

cleanEnv();
const bin = lookPath("claude");
const sessions = new Set<string>();
const dirs = new Map<string, string>(); // セッション ID → 作業場所
const live = new Set<Chat>();

// Chat は 1 つの claude。届いたメッセージを uuid ごと控える。
class Chat {
  readonly seen: SDKMessage[] = [];
  readonly #queue: SDKUserMessage[] = [];
  #wake: (() => void) | undefined;
  #closed = false;
  readonly #query;
  readonly #done: Promise<void>;
  #failure = "";
  #ended = false;
  sessionID = "";

  constructor(cwd: string, extra: Partial<Options> = {}) {
    this.#query = query({
      prompt: this.#input(),
      options: {
        cwd,
        model: "haiku",
        pathToClaudeCodeExecutable: bin,
        systemPrompt: { type: "preset", preset: "claude_code", append: "短く答えてください。", snapshot: false },
        settingsDelivery: "initialize",
        canUseTool: async (name, input) =>
          name === "Bash" && String(input["command"]).trim().startsWith("sleep ")
            ? { behavior: "allow", updatedInput: input }
            : { behavior: "deny", message: "試作では使えません" },
        ...extra,
      },
    });
    live.add(this);
    this.#done = this.#read(cwd);
  }

  async *#input(): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      while (this.#queue.length > 0) yield this.#queue.shift() as SDKUserMessage;
      if (this.#closed) return;
      await new Promise<void>((r) => {
        this.#wake = r;
      });
    }
  }

  async #read(cwd: string): Promise<void> {
    try {
      for await (const m of this.#query) {
        this.seen.push(m);
        if ("session_id" in m && typeof m.session_id === "string" && m.session_id !== "") {
          this.sessionID = m.session_id;
          sessions.add(m.session_id);
          dirs.set(m.session_id, cwd);
        }
      }
    } catch (e) {
      this.#failure = message(e);
    } finally {
      this.#ended = true;
    }
  }

  // send は uuid を付けて送り、その uuid を返す。
  send(text: string): UUID {
    const uuid = randomUUID();
    this.#queue.push({ type: "user", uuid, message: { role: "user", content: text }, parent_tool_use_id: null });
    this.#wake?.();
    return uuid;
  }

  // until は from 番目より後に cond を満たすメッセージが届くまで待つ。
  async until(from: number, cond: (m: SDKMessage) => boolean): Promise<SDKMessage> {
    const limit = Date.now() + turnTimeout;
    for (;;) {
      const hit = this.seen.slice(from).find(cond);
      if (hit !== undefined) return hit;
      if (this.#ended) throw new Error(`claude が終わりました: ${this.#failure || "理由なし"}`);
      if (Date.now() > limit) throw new Error("時間切れ");
      await Bun.sleep(100);
    }
  }

  // turn は送って、ターンの終わりの文を返す。
  async turn(text: string): Promise<{ uuid: UUID; text: string }> {
    const from = this.seen.length;
    const uuid = this.send(text);
    return { uuid, text: resultText(await this.until(from, (m) => m.type === "result")) };
  }

  // lastID は、時系列に残る(assistant か user の)最後のメッセージの uuid。
  lastID(): string {
    const m = this.seen.findLast((x) => x.type === "assistant" || x.type === "user");
    if (m === undefined || m.uuid === undefined) throw new Error("uuid の付いたメッセージがありません");
    return m.uuid;
  }

  async stop(): Promise<void> {
    this.#closed = true;
    this.#wake?.();
    const timer = setTimeout(() => this.#query.close(), 8000);
    await this.#done;
    clearTimeout(timer);
    live.delete(this);
  }
}

function resultText(m: SDKMessage): string {
  if (m.type !== "result") return "";
  return m.subtype === "success" ? m.result : `【失敗】${m.errors.join(" / ")}`;
}

// recall は指定した所から再開して、覚えている合言葉を聞く。失敗も文にして返す。
async function recall(cwd: string, extra: Partial<Options>): Promise<{ answer: string; sessionID: string }> {
  const c = new Chat(cwd, extra);
  try {
    const { text } = await c.turn(ask);
    return { answer: text, sessionID: c.sessionID };
  } catch (e) {
    return { answer: `【失敗】${message(e)}`, sessionID: c.sessionID };
  } finally {
    await c.stop();
  }
}

const report: string[] = [];
function verdict(name: string, answer: string, want: string[], not: string[]): void {
  const ok = want.every((w) => answer.includes(w)) && not.every((w) => !answer.includes(w));
  report.push(`${ok ? "PASS" : "FAIL"} ${name}\n     答え: ${answer.replaceAll("\n", " ").slice(0, 200)}`);
}

// 1: 2 つ目の発言の前に戻る。記録を分ける(forkSession)形と、同じセッションのままの形の両方。
async function basic(): Promise<void> {
  const cwd = realTempDir("tsumugi-rewind-basic-");
  const c = new Chat(cwd);
  await c.turn(teach("りんご"));
  const keep = c.lastID();
  const second = await c.turn(teach("みかん"));
  await c.stop();
  const at = { resume: c.sessionID, resumeSessionAt: keep, resumeDropsTurn: second.uuid };

  const fork = await recall(cwd, { ...at, forkSession: true });
  verdict("1a 分けて再開", fork.answer, ["りんご"], ["みかん"]);
  report.push(`     1a のセッション ID は${fork.sessionID === c.sessionID ? "同じ" : "変わる"}`);
  const forkAgain = await recall(cwd, { resume: fork.sessionID });
  verdict("1b 分けたあと、ふつうに再開", forkAgain.answer, ["りんご"], ["みかん"]);
  const original = await recall(cwd, { resume: c.sessionID, forkSession: true });
  verdict("1c 分けても元の記録は残る", original.answer, ["りんご", "みかん"], []);

  const same = await recall(cwd, at);
  verdict("1d 分けずに再開", same.answer, ["りんご"], ["みかん"]);
  report.push(`     1d のセッション ID は${same.sessionID === c.sessionID ? "同じ" : "変わる"}`);
  const sameAgain = await recall(cwd, { resume: same.sessionID });
  verdict("1e 分けなかったあと、ふつうに再開", sameAgain.answer, ["りんご"], ["みかん"]);
}

// 2: 作業中に割り込んで送った発言の前に戻る。
async function midTurn(): Promise<void> {
  const cwd = realTempDir("tsumugi-rewind-mid-");
  const c = new Chat(cwd);
  await c.turn(teach("りんご"));
  const from = c.seen.length;
  c.send("Bash で `sleep 8` をそのまま 1 回実行し、終わったら「済み」とだけ答えてください。");
  await c.until(
    from,
    (m) => m.type === "assistant" && m.message.content.some((b) => b.type === "tool_use" && b.name === "Bash"),
  );
  const atToolUse = c.lastID();
  const cut = c.send(teach("みかん"));
  await c.until(from, (m) => m.type === "user" && m.parent_tool_use_id === null && m.uuid !== cut);
  const atToolResult = c.lastID();
  await c.until(from, (m) => m.type === "result");
  await Bun.sleep(8000); // 割り込みが次のターンになったときに、それも終わらせる
  report.push(`     2 のターンの数: ${c.seen.slice(from).filter((m) => m.type === "result").length}`);
  await c.stop();

  const base = { resume: c.sessionID, forkSession: true };
  const all = await recall(cwd, base);
  verdict("2a 割り込んだ発言は記録に残る(前提)", all.answer, ["りんご", "みかん"], []);
  const [use, result, guarded] = await Promise.all([
    recall(cwd, { ...base, resumeSessionAt: atToolUse }),
    recall(cwd, { ...base, resumeSessionAt: atToolResult }),
    recall(cwd, { ...base, resumeSessionAt: atToolResult, resumeDropsTurn: cut }),
  ]);
  verdict("2b 送ったときの最後の記録(道具の呼び出し)に戻る", use.answer, ["りんご"], ["みかん"]);
  verdict("2c 道具の結果に戻る", result.answer, ["りんご"], ["みかん"]);
  verdict("2d 道具の結果に戻る(捨てる発言を確かめさせる)", guarded.answer, ["りんご"], ["みかん"]);
}

// 3: 圧縮したあとで、圧縮より前の発言の前に戻る。
async function compacted(): Promise<void> {
  const cwd = realTempDir("tsumugi-rewind-compact-");
  const c = new Chat(cwd);
  await c.turn(teach("りんご"));
  const keep = c.lastID();
  await c.turn(teach("みかん"));
  const from = c.seen.length;
  const compact = await c.turn("/compact");
  const did = c.seen.slice(from).some((m) => m.type === "system" && m.subtype === "compact_boundary");
  report.push(`     3 で圧縮が${did ? "起きた" : "起きていない(3 の結果は使えない)"}: ${compact.text.slice(0, 200)}`);
  const afterCompact = c.seen.findLast((m) => m.uuid !== undefined && m.type !== "result")?.uuid;
  await c.turn(teach("ぶどう"));
  await c.stop();

  const base = { resume: c.sessionID, forkSession: true };
  const [before, after] = await Promise.all([
    recall(cwd, { ...base, resumeSessionAt: keep }),
    recall(cwd, { ...base, resumeSessionAt: afterCompact }),
  ]);
  verdict("3a 圧縮より前に戻る", before.answer, ["りんご"], ["みかん", "ぶどう"]);
  verdict("3b 圧縮の直後に戻る", after.answer, ["りんご", "みかん"], ["ぶどう"]);
}

// 4: 同じセッションのまま、書き直しを重ねる。
async function twice(): Promise<void> {
  const cwd = realTempDir("tsumugi-rewind-twice-");
  const c = new Chat(cwd);
  await c.turn(teach("りんご"));
  const first = c.lastID();
  await c.turn(teach("みかん"));
  const second = c.lastID();
  await c.turn(teach("ぶどう"));
  await c.stop();

  // 戻って新しい合言葉を教え、その続きの記録の ID を返す
  const again = async (at: string, word: string): Promise<string> => {
    const r = new Chat(cwd, { resume: c.sessionID, resumeSessionAt: at });
    try {
      const { text } = await r.turn(teach(word));
      if (text.startsWith("【失敗】")) throw new Error(text);
      return r.lastID();
    } finally {
      await r.stop();
    }
  };
  const check = async (name: string, want: string[], not: string[]) => {
    const { answer } = await recall(cwd, { resume: c.sessionID, forkSession: true });
    verdict(name, answer, want, not);
  };

  await again(second, "もも");
  await check("4a 1 回目の書き直し", ["りんご", "みかん", "もも"], ["ぶどう"]);
  const third = await again(second, "メロン");
  await check("4b 同じ所をもう一度書き直す", ["りんご", "みかん", "メロン"], ["ぶどう", "もも"]);
  await again(third, "かき");
  await check("4c 書き直した続きで、次の発言を書き直す", ["りんご", "みかん", "メロン", "かき"], ["ぶどう", "もも"]);
  await again(first, "すいか");
  await check("4d さらに前の発言を書き直す", ["りんご", "すいか"], ["みかん", "ぶどう", "もも", "メロン", "かき"]);
}

async function cleanup(): Promise<void> {
  await Promise.allSettled([...live].map((c) => c.stop()));
  for (const id of sessions) {
    try {
      await deleteSession(id, { dir: dirs.get(id) });
    } catch (e) {
      console.warn(`セッション ${id} を消せません: ${message(e)}`);
    }
  }
  removeTemps();
}

process.once("SIGINT", () => void cleanup().finally(() => process.exit(130)));

console.log("確かめています(1〜3 分)");
const cases = { "1 基本": basic, "2 割り込み": midTurn, "3 圧縮": compacted, "4 重ねる": twice };
await Promise.all(
  Object.entries(cases)
    .filter(([name]) => process.argv[2] === undefined || name.startsWith(process.argv[2]))
    .map(([name, fn]) =>
      fn().catch((e: unknown) => {
        report.push(`FAIL ${name}: 途中で止まりました: ${message(e)}`);
      }),
    ),
);
await cleanup();
console.log(report.sort((a, b) => key(a).localeCompare(key(b))).join("\n"));

// 並べて流すので、番号の順に直して出す
function key(line: string): string {
  return /\d[a-e]?/.exec(line)?.[0] ?? "";
}
