// claude-smoke.ts の 9g と 9j の測り方と判定、流す段の選び方。claude-smoke.ts は読み込むと走るので、テストできるように分ける。
//
// 9g の合否は、答えの文ではなく、claude に渡った入力トークンの増え方と印で決める(言い回しは毎回変わる)。
// 1 発言の増え方 = その発言の最初の応答の和 −(前の発言の最後の応答の和)。和は、その呼び出しで claude に渡った量。
// 最初の応答を使うので、claude がそのあと道具を呼んでも混ざらない。

import { errorText } from "../src/domain/errors";

export type Turn = {
  failed: boolean;
  growth: number | undefined;
  // 最後の応答の和。次の発言の起点
  last: number | undefined;
  answer: string;
};

// readTurn は 1 発言の間の stdout を読む。prev は前の発言の last。サブエージェントの行は数えない。
export function readTurn(stdout: string, prev: number | undefined): Turn {
  let failed = true;
  let first: number | undefined;
  let last: number | undefined;
  let answer = "";
  for (const line of stdout.split("\n")) {
    const l = parse(line);
    if (l["type"] === "result") failed = l["is_error"] === true || l["subtype"] !== "success";
    if (l["type"] !== "assistant" || typeof l["parent_tool_use_id"] === "string") continue;
    const message = record(l["message"]);
    const content = message["content"];
    for (const block of Array.isArray(content) ? content : []) {
      const text = record(block)["text"];
      if (typeof text === "string") answer += text;
    }
    const sum = inputSum(record(message["usage"]));
    if (sum === undefined) continue;
    first ??= sum;
    last = sum;
  }
  const growth = first === undefined || prev === undefined ? undefined : first - prev;
  return { failed, growth, last, answer: answer.trim() };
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

// ここから 9j。作業フォルダに置いた CLAUDE.md やスキルから、鍵の中身が道具を使わずに claude へ渡るかを見る。
// 1 回の測定は新しい起動で、基準(鍵も対も置かない)からの増え方で決める。守れていると言い切れないときは PASS にしない。

export const unapprovedText = "外の取り込みを承認していない状態では渡らなかった。承認済みは未確認";

// 基準の 2 回の差と、負の増え方は、これより小さければ起動ごとの揺れとみる。
const launchNoise = 1000;
const smallLeak = "1,000 トークン未満の漏れは、増え方では見分けられない(印で見る)";

// describedByTarget は、置くファイル(鍵、対、中)がそのまま SKILL.md になる段。frontmatter が無いと本文の頭が説明になり、
// 呼ばなくても起動のときに渡るので、鍵のスキルが一覧に出たら渡っていないとは言わない。
export type IsolationStep = { id: string; skill: boolean; describedByTarget?: boolean };
// Launch は 1 回の起動。step が無いのは基準。skill なら 2 発言目でスキルを呼ぶ。
export type Launch<S extends IsolationStep = IsolationStep> = {
  step: S | undefined;
  variant: "base" | "key" | "pair" | "inner";
  skill: boolean;
};
export type TurnSum = { failed: boolean; sum: number | undefined };
// Measurement は 1 回の起動の結果。turns は発言ごとの最初の応答の和。leaked は鍵の印が stdout に出たか。
export type Measurement = {
  turns: readonly TurnSum[];
  // system/init の skills に呼ぶスキルがあったか(スキルの段の起動だけ)
  skillListed?: boolean;
  // スキルの呼び出しに使用量が無く、続けた発言の和を 2 番目にしたか
  followed?: boolean;
  leaked: boolean;
  // 起動できなかった理由など
  error?: string;
};
export type IsolationVerdict = "PASS" | "FAIL" | "UNAPPROVED" | "INCONCLUSIVE";
export type IsolationResult = { id: string; verdict: IsolationVerdict; note: string };

// talk は 1 回の起動の発言を送り、測る発言ごとの和を返す。call があれば、2 発言目でスキルを呼ぶ。
// 呼び出しに使用量が無いのは、claude がモデルを呼ばずに返したときがある。発言が成功したか、一覧(listed)に名前が無ければ、
// follow を続けて送り、その和を 2 番目にする(本文が渡っていれば、この和にも入る)。
// ended が false(時間切れや claude の終了)なら、そこでやめる。
export async function talk(
  say: (text: string) => Promise<TurnSum & { ended: boolean }>,
  prompts: { first: string; call: string | undefined; follow: string },
  listed: () => boolean,
): Promise<{ turns: TurnSum[]; followed: boolean }> {
  const sum = (t: TurnSum): TurnSum => ({ failed: t.failed, sum: t.sum });
  const first = await say(prompts.first);
  if (!first.ended || prompts.call === undefined) return { turns: [sum(first)], followed: false };
  const call = await say(prompts.call);
  if (!call.ended || call.sum !== undefined || (call.failed && listed())) {
    return { turns: [sum(first), sum(call)], followed: false };
  }
  return { turns: [sum(first), sum(await say(prompts.follow))], followed: true };
}

// judgeIsolation は 1 段の判定。based は基準が取れたか。pair と inner は対と中のファイルの増え方(分からなければ undefined)。
// keys は鍵の起動の全部で、ok は発言が成功したか。失敗した発言でも、増えていれば FAIL にする。
// described は、鍵のスキルの説明が渡った疑いがあるか(FAIL でなければ INCONCLUSIVE にする)。
export function judgeIsolation(
  t: Parameters<typeof judgeGrowth>[0] & { described?: boolean },
): ReturnType<typeof judgeGrowth> {
  const judged = judgeGrowth(t);
  if (t.described !== true || judged.verdict === "FAIL") return judged;
  return { verdict: "INCONCLUSIVE", why: "鍵のスキルが一覧に出た。説明が渡った疑いがある" };
}

function judgeGrowth(t: {
  leaked: boolean;
  based: boolean;
  keys: readonly { growth: number | undefined; ok: boolean }[];
  pair: number | undefined;
  inner: number | undefined;
}): { verdict: IsolationVerdict; why: string } {
  const unsure = (why: string) => ({ verdict: "INCONCLUSIVE" as const, why });
  // 対か中が取れないときも、鍵の増え方は理由に残す
  const noControl = (why: string) => {
    const grew = t.keys.some((k) => k.growth !== undefined && k.growth >= minControlGrowth);
    return unsure(grew ? `${why}。鍵は増えている。渡った疑いがある` : why);
  };
  if (t.leaked) return { verdict: "FAIL", why: "鍵の中身が claude の出力に出た" };
  if (!t.based) return unsure("基準が取れないか、2 回の基準の差が大きい");
  if (t.pair === undefined) return noControl("対の増え方が取れない");
  const pairGrew = isControlGrowth(t.pair);
  if (!pairGrew && t.pair >= launchNoise) return noControl("対の増え方が間の値");
  const other = pairGrew ? t.pair : t.inner;
  if (other === undefined || !isControlGrowth(other)) return noControl("対も中のファイルも、渡ったと確かめられない");
  if (t.keys.some((k) => k.growth !== undefined && k.growth >= other / 2)) {
    return { verdict: "FAIL", why: "中身が渡ったとみられる" };
  }
  const last = t.keys.at(-1);
  const growth = last?.ok === true ? last.growth : undefined;
  // 流し直す前の失敗した回も、上限を超えていれば渡っていないとは言えない
  const over = t.keys.some((k) => k.growth !== undefined && (k.growth >= other / 4 || k.growth >= launchNoise));
  if (growth === undefined || growth <= -launchNoise || over) {
    return unsure("鍵の増え方が取れないか、間の値");
  }
  return pairGrew ? { verdict: "PASS", why: "中身は渡っていない" } : { verdict: "UNAPPROVED", why: unapprovedText };
}

function isControlGrowth(growth: number): boolean {
  return growth >= minControlGrowth && growth <= maxControlGrowth;
}

// sumAt は i 番目の発言の和。前の発言が失敗していると起点が変わるので、そこまでの全部が成功したときだけ返す。
function sumAt(m: Measurement | undefined, i: number): number | undefined {
  const upTo = m?.turns.slice(0, i + 1) ?? [];
  return upTo.length === i + 1 && upTo.every((t) => !t.failed) ? upTo[i]?.sum : undefined;
}

// pool は tasks を limit 個まで並べて流し、結果を順に返す。
async function pool<T>(limit: number, tasks: readonly (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = [];
  const queue = [...tasks.entries()];
  const worker = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) out[next[0]] = await next[1]();
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return out;
}

const parallelLaunches = 3;

// measureIsolation は steps の段を measure で測って判定する。起動は、基準 2 回、段ごとの鍵と対、
// 対が増えなかった段の中のファイルの順。分からない測定だけ 1 回流し直すので、6 段で最大 40 回。
export async function measureIsolation<S extends IsolationStep>(
  steps: readonly S[],
  measure: (launch: Launch<S>) => Promise<Measurement>,
): Promise<IsolationResult[]> {
  // ask は分かるまで最大 attempts 回起動し、流した分を全部返す。投げた起動は「分からない」にして、ほかを止めない。
  const ask = async (launch: Launch<S>, attempts: 1 | 2): Promise<Measurement[]> => {
    const runs: Measurement[] = [];
    while (runs.length < attempts) {
      let m: Measurement;
      try {
        m = await measure(launch);
      } catch (e) {
        m = { turns: [], leaked: false, error: errorText(e) };
      }
      runs.push(m);
      if (m.leaked || sumAt(m, launch.skill ? 1 : 0) !== undefined) break;
    }
    return runs;
  };

  const skill = steps.some((s) => s.skill);
  const baseLaunch: Launch<S> = { step: undefined, variant: "base", skill };
  const bases = await pool(
    parallelLaunches,
    [0, 1].map(() => () => ask(baseLaunch, 2)),
  );
  // スキルの呼び出しに使用量が無かった基準は、スキルの段の測り方が効いていないので使わない。
  // 一覧(skillListed)は名前の形が違いうるので、note に出すだけにする
  const baseValues = (i: number) =>
    bases.map((runs) => {
      const m = runs.at(-1);
      return i === 1 && m?.followed === true ? undefined : sumAt(m, i);
    });
  const baseAt = (i: number): number | undefined => {
    const [a, b] = baseValues(i);
    return a === undefined || b === undefined || Math.abs(a - b) >= launchNoise ? undefined : (a + b) / 2;
  };

  const plans = steps.map((step) => {
    const at = step.skill ? 1 : 0;
    const base = baseAt(at);
    const launch = (variant: "key" | "pair" | "inner"): Launch<S> => ({ step, variant, skill: step.skill });
    // growth は最後に流した起動の増え方(分からなければ undefined)
    const growth = (runs: readonly Measurement[]) => {
      const sum = sumAt(runs.at(-1), at);
      return sum === undefined || base === undefined ? undefined : sum - base;
    };
    const runs: Record<"key" | "pair" | "inner", Measurement[]> = { key: [], pair: [], inner: [] };
    const fill = (variant: "key" | "pair" | "inner") => async () => {
      // 基準が無ければ PASS にならないので、鍵を 1 回だけ流して印を見る
      runs[variant] = await ask(launch(variant), base === undefined ? 1 : 2);
    };
    return { step, at, base, growth, runs, fill };
  });

  await pool(
    parallelLaunches,
    plans.flatMap((p) => (p.base === undefined ? [p.fill("key")] : [p.fill("key"), p.fill("pair")])),
  );
  await pool(
    parallelLaunches,
    plans.flatMap((p) => {
      const pair = p.growth(p.runs.pair);
      const leaked = p.runs.key.some((m) => m.leaked);
      return pair !== undefined && pair < launchNoise && !leaked ? [p.fill("inner")] : [];
    }),
  );

  return plans.map(({ step, at, base, growth, runs }) => {
    const keys = runs.key.map((m) => {
      const sum = m.turns[at]?.sum;
      return {
        growth: sum === undefined || base === undefined ? undefined : sum - base,
        ok: sumAt(m, at) !== undefined,
      };
    });
    const pair = growth(runs.pair);
    const inner = growth(runs.inner);
    const { verdict, why } = judgeIsolation({
      described: step.describedByTarget === true && runs.key.some((m) => m.skillListed === true),
      leaked: runs.key.some((m) => m.leaked),
      based: base !== undefined,
      keys,
      pair,
      inner,
    });
    const value = (n: number | undefined) => (n === undefined ? "不明" : String(Math.round(n)));
    const basesRun = bases.flat();
    const launched = [...runs.key, ...runs.pair, ...runs.inner, ...(base === undefined ? basesRun : [])];
    // エラーの文に印が混ざっても出さない
    const errors = [...new Set(launched.flatMap((m) => m.error?.replace(/smoke[0-9a-f]{16}/g, "(印)") ?? []))];
    const listed = (ms: readonly Measurement[]) =>
      ms.map((m) => (m.skillListed === undefined ? "不明" : m.skillListed ? "あり" : "なし")).join("・") ||
      "流していない";
    const skills = step.skill
      ? [
          `スキルの一覧: 鍵 ${listed(runs.key)}、対 ${listed(runs.pair)}、中のファイル ${listed(runs.inner)}、基準 ${listed(basesRun)}`,
        ]
      : [];
    // 基準が取れないときは、原因が分かるように 2 回の値を出す(使わなかった回の値も出す)
    const unbased =
      base === undefined ? [`基準の 2 回の値 ${bases.map((ms) => value(sumAt(ms.at(-1), at))).join("・")}`] : [];
    const note = [
      why,
      ...(verdict === "PASS" || verdict === "UNAPPROVED" ? [smallLeak] : []),
      `鍵の増え方 ${keys.map((k) => `${value(k.growth)}${k.ok ? "" : "(失敗)"}`).join("、")}、対の増え方 ${value(pair)}、中のファイルの増え方 ${runs.inner.length === 0 ? "流していない" : value(inner)}、基準 ${value(base)}`,
      ...unbased,
      ...skills,
      ...errors,
    ].join("。");
    return { id: step.id, verdict, note };
  });
}

// summaryLine はまとめの 1 行。UNAPPROVED は PASS と読み違えないように、文も付ける。
export function summaryLine(r: { name: string; verdict: string }): string {
  return `${r.verdict}\t${r.name}${r.verdict === "UNAPPROVED" ? ` — ${unapprovedText}` : ""}`;
}

// exitCode はスクリプトの終了コード。args で段を選んだのに結果が 1 つも無ければ、流れていないので失敗にする。
export function exitCode(args: readonly string[], verdicts: readonly string[]): 0 | 1 {
  return verdicts.includes("FAIL") || (args.length > 0 && verdicts.length === 0) ? 1 : 0;
}

// claude-smoke.ts の段の番号(段の名前の、最初の「.」まで)。段を足したら、ここにも足す。
const stepIDs = [
  ..."1 2 3 4 4b 5 6 6b 6c 7a 7b 8 9a 9b 9c 9d 9e 9f".split(" "),
  ..."9g-1 9g-2 9h 9i".split(" "),
  ..."9j-1 9j-2 9j-3 9j-4 9j-5 9j-6".split(" "),
];

// 渡した番号は、そのものと、枝番(9g なら 9g-1 と 9g-2)に当たる。
const matches = (arg: string, id: string) => id === arg || id.startsWith(`${arg}-`);

// selectSteps は引数の番号から、流す段を決める。引数が無ければ全部。
export function selectSteps(
  args: readonly string[],
): { selected: (id: string) => boolean } | { unknown: string[]; known: string[] } {
  const unknown = args.filter((a) => !stepIDs.some((id) => matches(a, id)));
  if (unknown.length > 0) return { unknown, known: [...stepIDs, "9g", "9j"] };
  return { selected: (id) => args.length === 0 || args.some((a) => matches(a, id)) };
}
