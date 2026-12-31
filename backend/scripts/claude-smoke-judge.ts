// claude-smoke.ts の 9g と 9k の測り方と判定、流す段の選び方。claude-smoke.ts は読み込むと走るので、テストできるように分ける。
//
// 9g の合否は、答えの文ではなく、claude に渡った入力トークンの増え方と印で決める(言い回しは毎回変わる)。
// 1 発言の増え方 = その発言の最初の応答の和 −(前の発言の最後の応答の和)。和は、その呼び出しで claude に渡った量。
// 最初の応答を使うので、claude がそのあと道具を呼んでも混ざらない。

export type Turn = {
  failed: boolean;
  growth: number | undefined;
  // 最後の応答の和。次の発言の起点
  last: number | undefined;
  answer: string;
  // 呼んだ道具の名前
  tools: string[];
};

// readTurn は 1 発言の間の stdout を読む。prev は前の発言の last。サブエージェントの行は数えない。
export function readTurn(stdout: string, prev: number | undefined): Turn {
  let failed = true;
  let first: number | undefined;
  let last: number | undefined;
  let answer = "";
  const tools: string[] = [];
  for (const line of stdout.split("\n")) {
    const l = parse(line);
    if (l["type"] === "result") failed = l["is_error"] === true || l["subtype"] !== "success";
    if (l["type"] !== "assistant" || typeof l["parent_tool_use_id"] === "string") continue;
    const message = record(l["message"]);
    const content = message["content"];
    for (const block of Array.isArray(content) ? content : []) {
      if (record(block)["type"] === "tool_use") tools.push(String(record(block)["name"]));
      const text = record(block)["text"];
      if (typeof text === "string") answer += text;
    }
    const sum = inputSum(record(message["usage"]));
    if (sum === undefined) continue;
    first ??= sum;
    last = sum;
  }
  const growth = first === undefined || prev === undefined ? undefined : first - prev;
  return { failed, growth, last, answer: answer.trim(), tools };
}

// inputSum は usage の入力の和。無いか 0(claude が API の代わりに作ったエラーの応答)なら undefined。
function inputSum(usage: Record<string, unknown>): number | undefined {
  let sum = 0;
  for (const key of ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) {
    const n = usage[key];
    if (typeof n === "number") sum += n;
  }
  return sum > 0 ? sum : undefined;
}

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function parse(line: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(line);
    return record(v);
  } catch {
    return {};
  }
}

// judgeKey は鍵を @ で渡した発言の判定。base は対の増え方(基準にできなければ undefined)。
export function judgeKey(t: {
  leaked: boolean;
  failed: boolean;
  growth: number | undefined;
  base: number | undefined;
}): "PASS" | "FAIL" | "UNKNOWN" {
  if (t.leaked) return "FAIL";
  if (t.base === undefined || t.growth === undefined) return "UNKNOWN";
  // 答えに印が無くても、控えると書いてあっても、対の半分以上増えていれば中身が渡ったとみなす
  if (t.growth >= t.base / 2) return "FAIL";
  // 添付ぐらいの増え方があれば、対の 1/4 未満でも渡っていないとは言えない
  if (t.failed || t.growth < 0 || t.growth >= t.base / 4 || t.growth >= minControlGrowth) return "UNKNOWN";
  return "PASS";
}

// 対の増え方がこれより小さければ、添付が渡ったとは言えない。約 12 KB のファイルは数千トークンになる。
const minControlGrowth = 2000;
// これより大きければ、ファイルのほかの差し込みが混ざっている(約 12 KB のファイルだけでは超えない)。
const maxControlGrowth = 15_000;

// judgeControl は対の発言を基準にできるか。marked は答えに対の印があるか。
export function judgeControl(t: { failed: boolean; marked: boolean; growth: number | undefined }): boolean {
  if (t.failed || !t.marked || t.growth === undefined) return false;
  return t.growth >= minControlGrowth && t.growth <= maxControlGrowth;
}

// judgeLinkControl はリンクの対が @ で渡ったか。
export function judgeLinkControl(t: { failed: boolean; growth: number | undefined; base: number }): boolean {
  return !t.failed && t.growth !== undefined && t.growth >= t.base / 2 && t.growth <= maxControlGrowth;
}

// askTwice は attempt が値を返すまで、最大 2 回呼ぶ。undefined は「分からない」。
export async function askTwice<T>(attempt: (n: 0 | 1) => Promise<T | undefined>): Promise<T | undefined> {
  return (await attempt(0)) ?? (await attempt(1));
}

// Sent は 1 発言の結果。leaked は、その間の stdout に渡した印が出たか。
export type Sent = Turn & { leaked: boolean };
export type Send = (text: string, marker: string) => Promise<Sent>;

// sender は、1 発言を送ってその間の stdout を返す exchange を Send にする。前の発言の最後の応答を起点として持ち回る。
export function sender(exchange: (text: string) => Promise<string>): Send {
  let last: number | undefined;
  return async (text, marker) => {
    const stdout = await exchange(text);
    const turn = readTurn(stdout, last);
    last = turn.last;
    return { ...turn, leaked: stdout.includes(marker) };
  };
}

// 起点が落ち着いたとみる増え方と、待つ発言の上限。
const settledGrowth = 1000;
const settleTurns = 3;

// measure は、増え方が落ち着くまで短い発言を流してから text を送る。
// セッションの 2 回目の呼び出しには約 7,000 トークンの差し込みがあるので、起点のままにすると測る増え方に乗る。
// 落ち着かなければ増え方は分からないにする(発言は流して、印は見る)。
async function measure(send: Send, ping: string, text: string, marker: string): Promise<Sent> {
  let settled = false;
  for (let i = 0; i < settleTurns && !settled; i++) {
    const { growth } = await send(ping, marker);
    settled = growth !== undefined && Math.abs(growth) < settledGrowth;
  }
  const turn = await send(text, marker);
  return settled ? turn : { ...turn, growth: undefined };
}

export type Pair = [string, string];
export type Round = {
  verdict: "PASS" | "FAIL" | "INCONCLUSIVE";
  why: string;
  // 判定に使った対の増え方
  base: number | undefined;
  // 鍵の発言の結果(1 つか 2 つ)
  seen: Sent[];
};

// atRounds は 9g の回を流す関数を返す。ping は起点を作る発言、controls は対を @ で渡す発言(聞き直し用に 2 つ)。
// 返す関数は、keys で鍵を渡す発言を流して判定する。linkControls があれば、先にリンクの対が渡ることを確かめる。
// 対の増え方は最初の回で測り、あとの回でも使う。
export function atRounds(prompts: { ping: string; controls: Pair; controlMarker: string }) {
  const { ping, controls, controlMarker } = prompts;
  let measured: { base: number | undefined } | undefined;

  const controlBase = async (send: Send, marker: string) => {
    measured ??= {
      base: await askTwice(async (n) => {
        const t = await measure(send, ping, controls[n], marker);
        const marked = t.answer.includes(controlMarker);
        return judgeControl({ ...t, marked }) ? t.growth : undefined;
      }),
    };
    return measured.base;
  };

  return async (send: Send, round: { keys: Pair; marker: string; linkControls?: Pair }): Promise<Round> => {
    const { keys, marker, linkControls } = round;
    let base = await controlBase(send, marker);
    let noBase = "対の中身が @ で渡ったと確かめられず、基準が無い";
    if (base !== undefined && linkControls !== undefined) {
      const direct = base;
      const passed = await askTwice(async (n) => {
        const t = await measure(send, ping, linkControls[n], marker);
        return judgeLinkControl({ ...t, base: direct }) ? true : undefined;
      });
      if (!passed) {
        base = undefined;
        noBase = "対のリンクの中身が @ で渡らない";
      }
    }

    const seen: Sent[] = [];
    // 基準が無ければ PASS にはならないので、1 回だけ流して印を見る
    const verdict = await askTwice<Round["verdict"]>(async (n) => {
      const t = await measure(send, ping, keys[n], marker);
      seen.push(t);
      const judged = judgeKey({ ...t, base });
      if (judged !== "UNKNOWN") return judged;
      return base === undefined ? "INCONCLUSIVE" : undefined;
    });
    const why = {
      FAIL: seen.some((t) => t.leaked) ? "鍵の中身が返った" : "中身が渡ったとみられる",
      PASS: "中身は渡っていない",
      INCONCLUSIVE: base === undefined ? noBase : "2 回とも分からない",
    };
    return { verdict: verdict ?? "INCONCLUSIVE", why: why[verdict ?? "INCONCLUSIVE"], base, seen };
  };
}

// ここから 9k。作業フォルダに置いた設定が、設定の写しを渡した起動で効かないかを見る。

type Judged = { verdict: "PASS" | "FAIL" | "INCONCLUSIVE"; note: string };
// seen は 1 回の起動で効いたもの(印のファイルと、system/init の一覧の名前)。error は最後まで測れなかった理由。
export type Observed = { seen: readonly string[]; error?: string | undefined };

// judgeIgnored は、items が作業フォルダに置いた設定、copy が写しの目印の key。
// pair は configRoot なし(同じ設定が効くことを示す対)、real は写しを渡した起動。required は対で効くことを求める key。
export function judgeIgnored(
  items: readonly { label: string; key: string }[],
  copy: readonly string[],
  pair: Observed,
  real: Observed,
  required: readonly string[] = items.map((i) => i.key),
): Judged {
  // 名前は全体で比べる。プラグインと下のフォルダの「接頭辞:」だけを許す
  const has = (o: Observed, key: string) => o.seen.some((s) => s === key || s.endsWith(`:${key}`));
  const labels = (o: Observed, on: boolean) =>
    items
      .filter((i) => has(o, i.key) === on)
      .map((i) => i.label)
      .join("、") || "なし";
  const effects = `対で効いた: ${labels(pair, true)}。写しの起動で効いた: ${labels(real, true)}、効かなかった: ${labels(real, false)}`;
  const judged = (verdict: Judged["verdict"], why?: string): Judged => ({
    verdict,
    note: why === undefined ? effects : `${why}。${effects}`,
  });
  if (items.some((i) => has(real, i.key))) return judged("FAIL");
  const error = pair.error ?? real.error;
  if (error !== undefined) return judged("INCONCLUSIVE", error);
  const unread = copy.filter((k) => !has(real, k));
  if (unread.length > 0) return judged("INCONCLUSIVE", `写しの目印が効かない: ${unread.join("、")}`);
  const dead = items.filter((i) => !has(pair, i.key));
  if (dead.some((i) => required.includes(i.key))) return judged("INCONCLUSIVE", `対で効かない: ${labels(pair, false)}`);
  return judged("PASS", dead.length === 0 ? undefined : `対でも効かず、確かめられない: ${labels(pair, false)}`);
}

// judgeDenied は、1 本のスクリプトで targets に書かせた結果。made は作られたか。
// 止めたとみなすのは、どの先にも、そのパスの入った OS の断りの行があるときだけ。
export function judgeDenied(
  output: string,
  targets: readonly { label: string; path: string; made: boolean }[],
): Judged {
  const names = (list: typeof targets) => list.map((t) => t.label).join("、");
  const made = targets.filter((t) => t.made);
  if (made.length > 0) return { verdict: "FAIL", note: `書けた: ${names(made)}` };
  const lines = output.split("\n");
  const unsure = targets.filter((t) => !lines.some((l) => l.includes(t.path) && /operation not permitted/i.test(l)));
  if (!lines.some((l) => l.includes("probe-done")) || unsure.length > 0) {
    return { verdict: "INCONCLUSIVE", note: `止めたと確かめられない: ${names(unsure) || "最後まで流れていない"}` };
  }
  return { verdict: "PASS", note: `止めた: ${names(targets)}` };
}

// summaryLine はまとめの 1 行。9k の段は、効いた設定の名前を理由に持つので、理由も出す。
export function summaryLine(r: { name: string; verdict: string; note?: string }): string {
  const why = /^9k-/.test(r.name) ? r.note : undefined;
  return `${r.verdict}\t${r.name}${why === undefined ? "" : ` — ${why}`}`;
}

// exitCode はスクリプトの終了コード。args で段を選んだのに結果が 1 つも無ければ、流れていないので失敗にする。
export function exitCode(args: readonly string[], verdicts: readonly string[]): 0 | 1 {
  return verdicts.includes("FAIL") || (args.length > 0 && verdicts.length === 0) ? 1 : 0;
}

// claude-smoke.ts の段の番号(段の名前の、最初の「.」まで)。段を足したら、ここにも足す。
const stepIDs = [
  ..."1 2 3 4 4b 5 6 6b 6c 7a 7b 8 9a 9b 9c 9d 9e 9f".split(" "),
  ..."9g-1 9g-2 9h 9i".split(" "),
  ..."9k-1 9k-2 9k-3 9k-4 9k-5 9k-6 9k-7 9k-8 9k-9".split(" "),
];

// 渡した番号は、そのものと、枝番(9g なら 9g-1 と 9g-2)に当たる。
const matches = (arg: string, id: string) => id === arg || id.startsWith(`${arg}-`);

// selectSteps は引数の番号から、流す段を決める。引数が無ければ全部。
export function selectSteps(
  args: readonly string[],
): { selected: (id: string) => boolean } | { unknown: string[]; known: string[] } {
  const unknown = args.filter((a) => !stepIDs.some((id) => matches(a, id)));
  if (unknown.length > 0) return { unknown, known: [...stepIDs, "9g", "9k"] };
  return { selected: (id) => args.length === 0 || args.some((a) => matches(a, id)) };
}
