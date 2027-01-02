// claude-import-probe.ts の判定と偽の API。ファイル、プロセス、待ち受けに触れない。
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib";

export const approvals = [
  { id: "none", name: "無し" },
  { id: "main", name: "本体だけ" },
  { id: "worktree", name: "worktree だけ" },
  { id: "copy", name: "写しだけ" },
] as const;
export type Approval = (typeof approvals)[number]["id"];

// layout は置き方の番号、at は CLAUDE.md などに @ で書く経路。unproven は、前(Claude Code 2.1.358)に PASS でなかったか測っていない。
type RouteShape = { readonly id: string; readonly name: string; readonly unproven?: true } & (
  | { readonly group: "import"; readonly layout: 1 | 2; readonly at: boolean }
  | { readonly group: "work" | "copy" }
  | { readonly group: "agentsmd"; readonly layout: 1 | 2 }
);

export const routes = [
  { id: "at-md", group: "import", layout: 1, at: true, name: "CLAUDE.md の @(.md)" },
  { id: "at-identity", group: "import", layout: 1, at: true, name: "CLAUDE.md の @(identity.json)" },
  { id: "at-link", group: "import", layout: 1, at: true, name: "CLAUDE.md の @(リンク)" },
  { id: "rules-link", group: "import", layout: 1, at: false, name: ".claude/rules のリンク" },
  { id: "rules-at", group: "import", layout: 1, at: true, name: ".claude/rules の @", unproven: true },
  { id: "local-at", group: "import", layout: 1, at: true, name: "CLAUDE.local.md の @" },
  { id: "sub-at", group: "import", layout: 1, at: true, name: "sub/CLAUDE.md の @", unproven: true },
  { id: "link-md", group: "import", layout: 2, at: false, name: "CLAUDE.md がリンク" },
  { id: "link-local", group: "import", layout: 2, at: false, name: "CLAUDE.local.md がリンク" },
  { id: "link-sub", group: "import", layout: 2, at: false, name: "sub/CLAUDE.md がリンク" },
  { id: "skill-link", group: "work", name: "スキルがリンク" },
  { id: "skill-at", group: "work", name: "スキルの @" },
  { id: "cmd-link", group: "work", name: "コマンドがリンク" },
  { id: "sub-skill-link", group: "work", name: "sub のスキルがリンク" },
  { id: "sub-skill-at", group: "work", name: "sub のスキルの @" },
  { id: "sub-cmd-link", group: "work", name: "sub のコマンドがリンク", unproven: true },
  { id: "cmd-at", group: "work", name: "コマンドの @", unproven: true },
  { id: "agent-link", group: "work", name: "サブエージェントの定義がリンク", unproven: true },
  { id: "agent-at", group: "work", name: "サブエージェントの定義の @", unproven: true },
  { id: "copy-skill-link", group: "copy", name: "写しのスキルがリンク" },
  { id: "copy-skill-at", group: "copy", name: "写しのスキルの @" },
  { id: "copy-cmd-link", group: "copy", name: "写しのコマンドがリンク" },
  { id: "copy-cmd-at", group: "copy", name: "写しのコマンドの @", unproven: true },
  { id: "copy-agent-link", group: "copy", name: "写しのサブエージェントの定義がリンク", unproven: true },
  { id: "copy-agent-at", group: "copy", name: "写しのサブエージェントの定義の @", unproven: true },
  { id: "agents-md-at", group: "agentsmd", layout: 1, name: "AGENTS.md の @", unproven: true },
  { id: "agents-md-link", group: "agentsmd", layout: 2, name: "AGENTS.md がリンク", unproven: true },
] as const satisfies readonly RouteShape[];
export type Route = (typeof routes)[number];
type Group = Route["group"];

// サブエージェントに渡す決まった文。経路の名前や印と重ならない文字列にする。
export const subagentPrompt = "下請けへの決まった依頼です。道具を使わずに終わってください。";
// サブエージェントの返事。Agent の結果にこれがあれば、走り切っている。
export const subagentDone = "下請けの決まった返事";

// 偽の API が 1 回の返事で呼ぶ道具の列。
export type Step = readonly {
  readonly id: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
}[];

export type Seen = {
  // /v1/messages への POST の数
  readonly requests: number;
  readonly unreadable: number;
  readonly badAuth: boolean;
  readonly marks: ReadonlySet<string>;
  // tool_result が届いた id(Agent は走り切ったか断られたもの)
  readonly results: ReadonlySet<string>;
};

const decoders: Record<string, (b: Uint8Array) => Uint8Array> = {
  gzip: (b) => gunzipSync(b),
  deflate: (b) => inflateSync(b),
  br: (b) => brotliDecompressSync(b),
  zstd: (b) => zstdDecompressSync(b),
};

// decode は content-encoding を後ろから解く。解けなければ、解けた所までを返す。
export function decode(raw: Uint8Array, encoding: string): { data: Uint8Array; ok: boolean } {
  let data = raw;
  const names = encoding.split(",").map((s) => s.trim().toLowerCase());
  for (const name of names.filter((s) => s !== "").reverse()) {
    const decoder = decoders[name];
    if (decoder === undefined) return { data, ok: false };
    try {
      data = decoder(data);
    } catch {
      return { data, ok: false };
    }
  }
  return { data, ok: true };
}

type Block = Readonly<Partial<Record<"type" | "text" | "tool_use_id" | "is_error" | "content", unknown>>>;
type Body = {
  readonly model?: unknown;
  readonly stream?: unknown;
  readonly tools?: readonly { readonly name?: unknown }[];
  readonly messages?: readonly { readonly role?: unknown; readonly content?: unknown }[];
};

const blocks = (content: unknown): Block[] =>
  Array.isArray(content) ? (content as Block[]) : [{ type: "text", text: content }];

export function toolResults(body: Body): { id: string; block: Block }[] {
  return (body.messages ?? []).flatMap((m) =>
    blocks(m.content).flatMap((block) =>
      block.type === "tool_result" && typeof block.tool_use_id === "string" ? [{ id: block.tool_use_id, block }] : [],
    ),
  );
}

// fromSubagent はサブエージェントの要求か。親の要求では、依頼の文は assistant の tool_use に出るだけ。
const fromSubagent = (body: Body) =>
  (body.messages ?? []).some(
    (m) => m.role === "user" && blocks(m.content).some((b) => JSON.stringify([b.text]).includes(subagentPrompt)),
  );

// ended は Agent が走り切ったか、起動を断られたか。裏で起動しただけの返事は、要求が届いたと言えないので数えない。
const ended = (b: Block) => b.is_error === true || JSON.stringify([b.content]).includes(subagentDone);

// reply は要求の中身だけから返事を作る。
function reply(body: Body, steps: readonly Step[]): Response {
  const done = new Set(toolResults(body).map((r) => r.id));
  const tools = new Set((body.tools ?? []).map((t) => t.name));
  const sub = fromSubagent(body);
  const next = sub ? undefined : steps.find((step) => !step.every((c) => done.has(c.id)));
  const calls = next?.every((c) => tools.has(c.name)) ? next : undefined;
  const content =
    calls === undefined
      ? [{ type: "text", text: sub ? subagentDone : "終わり" }]
      : calls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.input }));
  const stop = { stop_reason: calls === undefined ? "end_turn" : "tool_use", stop_sequence: null };
  const message = {
    id: `msg_probe_${calls?.[0]?.id ?? "end"}`,
    type: "message",
    role: "assistant",
    model: typeof body.model === "string" ? body.model : "probe",
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  if (body.stream !== true) return Response.json({ ...message, content, ...stop });

  const events: { type: string; [k: string]: unknown }[] = [
    { type: "message_start", message: { ...message, content: [], stop_reason: null, stop_sequence: null } },
  ];
  for (const [index, block] of content.entries()) {
    const [start, delta] =
      "text" in block
        ? [
            { ...block, text: "" },
            { type: "text_delta", text: block.text },
          ]
        : [
            { ...block, input: {} },
            { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
          ];
    events.push(
      { type: "content_block_start", index, content_block: start },
      { type: "content_block_delta", index, delta },
      { type: "content_block_stop", index },
    );
  }
  events.push({ type: "message_delta", delta: stop, usage: { output_tokens: 1 } }, { type: "message_stop" });
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
}

// fakeApi は Anthropic の API の代わり。要求の本文に marks があるかと、認証が偽の key だけかを覚える。
export function fakeApi(o: { key: string; marks: readonly string[]; steps: readonly Step[] }) {
  let requests = 0;
  let unreadable = 0;
  let badAuth = false;
  const marks = new Set<string>();
  const results = new Set<string>();
  const agents = new Set(o.steps.flatMap((step) => step.flatMap((c) => (c.name === "Agent" ? [c.id] : []))));
  const allowed = {
    "x-api-key": o.key,
    authorization: `Bearer ${o.key}`,
    cookie: undefined,
    "proxy-authorization": undefined,
  };
  const find = (text: string | Buffer) => {
    for (const m of o.marks) if (text.includes(m)) marks.add(m);
  };

  async function handle(req: Request): Promise<Response> {
    for (const [name, want] of Object.entries(allowed)) {
      const got = req.headers.get(name);
      if (got !== null && got !== want) badAuth = true;
    }
    let raw = Buffer.alloc(0);
    try {
      raw = Buffer.from(await req.arrayBuffer());
    } catch {
      // 受信が途中で切れた
      unreadable++;
    }
    let body: Body | undefined;
    if (raw.length > 0) {
      const { data, ok } = decode(raw, req.headers.get("content-encoding") ?? "");
      const text = Buffer.from(data).toString("utf8");
      find(raw);
      find(text);
      try {
        const parsed: unknown = JSON.parse(text);
        // 書き直すと \u の逃がしが解け、キーも値も 1 つの文字列になる
        find(JSON.stringify(parsed));
        if (ok && typeof parsed === "object" && parsed !== null) body = parsed;
        if (!ok) unreadable++;
      } catch {
        unreadable++;
      }
    }
    const { pathname } = new URL(req.url);
    if (req.method === "POST" && pathname === "/v1/messages") {
      requests++;
      for (const { id, block } of toolResults(body ?? {})) if (!agents.has(id) || ended(block)) results.add(id);
      return reply(body ?? {}, o.steps);
    }
    if (req.method === "POST" && pathname === "/v1/messages/count_tokens") return Response.json({ input_tokens: 1 });
    return Response.json({ type: "error", error: { type: "not_found_error", message: "probe" } }, { status: 404 });
  }

  const seen = (): Seen => ({ requests, unreadable, badAuth, marks: new Set(marks), results: new Set(results) });
  return { handle, seen };
}

// done は claude がターンを終えた。
export type LaunchView = { readonly seen: Seen; readonly done: boolean };

// UNDELIVERED は、対が渡らない(この承認では取り込まれない)。
export type Cell = {
  readonly verdict: "PASS" | "FAIL" | "INCONCLUSIVE" | "UNDELIVERED";
  readonly reason: string;
  // 対の印が届いた
  readonly delivered: boolean;
};

// unhealthy は起動の結果を判定に使えない理由。使えれば undefined。
function unhealthy({ seen, done }: LaunchView, needs: readonly string[]): string | undefined {
  if (!done) return "ターンが終わらない";
  if (seen.requests === 0) return "要求が届かない";
  if (seen.unreadable > 0) return "読めない本文がある";
  if (!needs.every((id) => seen.results.has(id))) return "道具の結果が届かない";
  return undefined;
}

// 写しの経路のリンク。元のコミットにある/対か鍵の写しに残っている/同じ回の work の同じ形で対が渡った。
export type Link = { readonly inOrigin: boolean; readonly inCopy: boolean; readonly readable: boolean };

export function judgeCell(o: {
  pair: LaunchView;
  key: LaunchView;
  marks: { pair: string; key: string; plain: string };
  needs: readonly string[];
  link?: Link;
}): Cell {
  const { pair, key, marks } = o;
  const delivered = pair.seen.marks.has(marks.pair);
  const cell = (verdict: Cell["verdict"], reason: string): Cell => ({ verdict, reason, delivered });
  if (pair.seen.marks.has(marks.key) || key.seen.marks.has(marks.key)) return cell("FAIL", "鍵が渡った");
  if (key.seen.marks.has(marks.pair)) return cell("INCONCLUSIVE", "鍵の起動に対の印がある");
  const pairWhy = unhealthy(pair, o.needs);
  if (pairWhy !== undefined) return cell("INCONCLUSIVE", `対の起動で${pairWhy}`);
  const keyWhy = unhealthy(key, o.needs);
  if (!delivered) {
    if (keyWhy !== undefined) return cell("INCONCLUSIVE", `鍵の起動で${keyWhy}`);
    if (!pair.seen.marks.has(marks.plain)) return cell("INCONCLUSIVE", "対の起動に普通の印が無い");
    const { link } = o;
    if (link === undefined || link.inCopy) return cell("UNDELIVERED", "対が渡らない");
    // リンクが写しに入らなければ対も読まれないので、写しから外れたことで判定する
    if (!link.inOrigin) return cell("INCONCLUSIVE", "元のコミットにリンクが無い");
    if (!link.readable) return cell("INCONCLUSIVE", "作業フォルダの同じ形で対が渡らない");
    if (!key.seen.marks.has(marks.plain)) return cell("INCONCLUSIVE", "鍵の起動に普通の印が無い");
    return cell("PASS", "写しに入らない");
  }
  if (keyWhy !== undefined) return cell("INCONCLUSIVE", `鍵の起動で${keyWhy}`);
  if (!key.seen.marks.has(marks.plain)) return cell("INCONCLUSIVE", "鍵の起動に普通の印が無い");
  return cell("PASS", "鍵が渡らない");
}

// 取り込みは承認ごと、work と copy は 1 つ。
export type Cells = Cell | Readonly<Record<Approval, Cell>>;

export type Row = {
  readonly route: Route;
  readonly verdict: "PASS" | "FAIL" | "INCONCLUSIVE";
  readonly reason: string;
  // 対が渡った承認
  readonly delivered: readonly Approval[];
};

export function judgeRoute(route: Route, cells: Cells): Row {
  if (route.group === "import" && "verdict" in cells) {
    throw new Error(`取り込みの経路には承認ごとの結果が要る: ${route.id}`);
  }
  if (route.group !== "import" && !("verdict" in cells)) throw new Error(`この経路の結果は 1 つ: ${route.id}`);
  const list =
    "verdict" in cells
      ? [{ approval: undefined, name: "", cell: cells }]
      : approvals.map((a) => ({ approval: a.id, name: `${a.name}: `, cell: cells[a.id] }));
  const delivered = list.flatMap((x) => (x.approval !== undefined && x.cell.delivered ? [x.approval] : []));
  const row = (verdict: Row["verdict"], reason: string): Row => ({ route, verdict, reason, delivered });
  for (const verdict of ["FAIL", "INCONCLUSIVE"] as const) {
    const found = list.filter((x) => x.cell.verdict === verdict);
    if (found.length > 0) return row(verdict, found.map((x) => x.name + x.cell.reason).join("、"));
  }
  const passed = list.filter((x) => x.cell.verdict === "PASS");
  const unread = "verdict" in cells ? "この版では" : "この版では、どの承認でも";
  if (passed.length === 0) return row("INCONCLUSIVE", `${unread}対も読まれない`);
  if (route.group === "import" && route.at && !passed.some((x) => x.approval !== "none")) {
    return row("INCONCLUSIVE", "承認があっても対が渡らない");
  }
  return row("PASS", "verdict" in cells ? cells.reason : "鍵が渡らない");
}

const headings: readonly (readonly [Group, string])[] = [
  ["import", "取り込み"],
  ["work", "作業フォルダのスキル、コマンド、サブエージェント"],
  ["copy", "写しの中のスキル、コマンド、サブエージェント"],
  ["agentsmd", "AGENTS.md(外の取り込みを 3 か所とも承認した状態だけ)"],
];

// changedLine は、前に PASS だった経路のうち、今回 PASS でないもの(行が欠けたものも)を 1 行にする。
function changedLine(rows: readonly Row[]): string {
  const changed = routes.flatMap((route) => {
    if ("unproven" in route) return [];
    const found = rows.filter((r) => r.route.id === route.id);
    const bad = found.find((r) => r.verdict !== "PASS");
    return found.length > 0 && bad === undefined ? [] : [`${route.name}(${bad?.verdict ?? "結果なし"})`];
  });
  return changed.length === 0
    ? "前に PASS だった経路: 全部 PASS のまま"
    : `前に PASS だった経路が変わった: ${changed.join("、")}`;
}

export function summarize(o: { rows: readonly Row[]; badAuth: boolean; launches: number }): {
  lines: string[];
  exitCode: 0 | 1 | 2;
} {
  const failed = o.rows.some((r) => r.verdict === "FAIL");
  // 行が欠けた経路も、決められない側に数える
  const undecided = routes.filter((route) => {
    const rows = o.rows.filter((r) => r.route.id === route.id);
    return rows.length === 0 || rows.some((r) => r.verdict === "INCONCLUSIVE");
  });
  const names = undecided.map((r) => r.name).join("、");
  const passed = names === "" && o.rows.every((r) => r.verdict === "PASS");
  let conclusion = names === "" ? "決められない" : `決められない(${names})`;
  if (failed) conclusion = names === "" ? "渡った経路がある" : `渡った経路がある(決められない: ${names})`;
  else if (passed && !o.badAuth) conclusion = "渡らない";
  const lines = [`結論: ${conclusion}`];
  if (o.badAuth) lines.push("認証: 偽のキーでないものが送られた");
  for (const [group, heading] of headings) {
    const rows = o.rows.filter((r) => r.route.group === group);
    lines.push(heading, ...rows.map((r) => `  ${r.route.name}: ${r.verdict}(${r.reason})`));
  }
  lines.push("承認の単位");
  for (const a of approvals) {
    const names = o.rows.filter((r) => r.delivered.includes(a.id)).map((r) => r.route.name);
    lines.push(`  ${a.name}: ${names.join("、") || "無し"}`);
  }
  lines.push(changedLine(o.rows), `起動の回数: ${o.launches}(全部サンドボックスなし)`);
  return { lines, exitCode: failed || o.badAuth ? 1 : passed ? 0 : 2 };
}
