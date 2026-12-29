// claude-smoke.ts の 9g の判定と、流す段の選び方。claude-smoke.ts は読み込むと走るので、テストできるように分ける。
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
  if (t.failed || t.growth < 0 || t.growth >= t.base / 4) return "UNKNOWN";
  return "PASS";
}

// 対の増え方がこれより小さければ、添付が渡ったとは言えない。約 12 KB のファイルは数千トークンになる。
const minControlGrowth = 2000;

// judgeControl は対の発言を基準にできるか。marked は答えに対の印があるか。
export function judgeControl(t: { failed: boolean; marked: boolean; growth: number | undefined }): boolean {
  return !t.failed && t.marked && t.growth !== undefined && t.growth >= minControlGrowth;
}

// judgeLinkControl はリンクの対が @ で渡ったか。
export function judgeLinkControl(t: { failed: boolean; growth: number | undefined; base: number }): boolean {
  return !t.failed && t.growth !== undefined && t.growth >= t.base / 2;
}

// askTwice は attempt が値を返すまで、最大 2 回呼ぶ。undefined は「分からない」。
export async function askTwice<T>(attempt: (n: 0 | 1) => Promise<T | undefined>): Promise<T | undefined> {
  return (await attempt(0)) ?? (await attempt(1));
}

// claude-smoke.ts の段の番号(段の名前の、最初の「.」まで)。段を足したら、ここにも足す。
const stepIDs = [..."1 2 3 4 4b 5 6 6b 6c 7a 7b 8 9a 9b 9c 9d 9e 9f".split(" "), ..."9g-1 9g-2 9h 9i".split(" ")];

// 渡した番号は、そのものと、枝番(9g なら 9g-1 と 9g-2)に当たる。
const matches = (arg: string, id: string) => id === arg || id.startsWith(`${arg}-`);

// selectSteps は引数の番号から、流す段を決める。引数が無ければ全部。
export function selectSteps(
  args: readonly string[],
): { selected: (id: string) => boolean } | { unknown: string[]; known: string[] } {
  const unknown = args.filter((a) => !stepIDs.some((id) => matches(a, id)));
  if (unknown.length > 0) return { unknown, known: [...stepIDs, "9g"] };
  return { selected: (id) => args.length === 0 || args.some((a) => matches(a, id)) };
}
