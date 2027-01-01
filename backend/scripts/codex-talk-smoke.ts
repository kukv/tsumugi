// アプリが使うアダプターと守り(src/infra/agent/codex/)で本物の codex と会話し、記録に正しく残ることを、利用者の枠を使わずに確かめる。
//   cd backend && bun scripts/codex-talk-smoke.ts    # macOS。CI が流す。サンドボックスの中では動かない
// 接続先は手元の偽の Responses API で、CODEX_HOME も一時のものにする。利用者の ~/.codex とログインは読まない。
// 書くのは自分で作ったフォルダ(終わったら消す)と、最後に場所を出すログだけ。
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { Process, StartOptions, ToolSpec } from "../src/app/session/cli";
import { newSessionID } from "../src/domain/agent/agent";
import * as fspath from "../src/domain/fspath/fspath";
import * as model from "../src/domain/model/model";
import type * as timeline from "../src/domain/timeline/timeline";
import { CodexAdapter } from "../src/infra/agent/codex/adapter";
import { newOpenGuard } from "../src/infra/agent/codex/guard";
import { agentWorkspace, type Call, check, fakeApi, listen, log, modelNames, note, results } from "./codex-common";

const turnTimeout = 60_000;
const stopTimeout = 10_000;

// Talk は 1 つの会話の記録を読みためる。
class Talk {
  readonly events: timeline.Event[] = [];
  readonly #p: Process;
  readonly #done: Promise<void>;
  #wake: () => void = () => {};

  constructor(p: Process) {
    this.#p = p;
    this.#done = this.#read();
  }

  async #read(): Promise<void> {
    for await (const e of this.#p.events()) {
      log.push(`[記録] ${JSON.stringify(e).slice(0, 1500)}`);
      this.events.push(e);
      this.#wake();
    }
  }

  // turn は発言 1 つを送り、ターンの終わりまでに届いた記録を返す。
  async turn(name: string): Promise<timeline.Event[]> {
    const from = this.events.length;
    await this.#p.sendUser(`CASE:${name}`, [], crypto.randomUUID());
    const end = Date.now() + turnTimeout;
    while (!this.events.slice(from).some((e) => e.kind === "turn_end")) {
      if (Date.now() > end) throw new Error(`${name}: ターンが終わりません`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    return this.events.slice(from);
  }

  async stop(): Promise<void> {
    await this.#p.stop(stopTimeout);
    await this.#done;
  }
}

async function main(): Promise<void> {
  // Codex のサンドボックスが書き込みを許す一時ディレクトリを避ける
  const base = realpathSync(mkdtempSync(path.join(homedir(), "Library", "Caches", "tct-")));
  const at = (...p: string[]) => path.join(base, ...p);
  const servers: Server[] = [];
  const procs: Process[] = [];
  try {
    for (const d of ["home", "secret", "outside"]) mkdirSync(at(d));
    const { opts } = await agentWorkspace(base);
    const wt = opts.cwd.toString();
    const received: string[] = [];
    const wsMsg: ToolSpec = {
      name: "ws_msg",
      description: "probe",
      input: { to: { description: "probe", optional: false } },
      handle: async ({ to = "" }) => {
        received.push(to);
        return { text: `届いた ${to}`, isError: false };
      },
    };
    const patch = (file: string) => `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`;
    const cases = new Map<string, Call>([
      ["shell", { kind: "shell", value: "echo x > shell.txt; echo done-$((1+1))" }],
      ["patch", { kind: "patch", value: patch("patch.txt") }],
      ["ws", { kind: "ws", value: "first" }],
      ["patch-outside", { kind: "patch", value: patch("../../outside/patch.txt") }],
      ["branch", { kind: "shell", value: "git switch -c other" }],
      ["sandbox-write", { kind: "shell", value: `echo x > '${at("outside", "a.txt")}'` }],
      ["ws-again", { kind: "ws", value: "second" }],
    ]);
    const adapter = new CodexAdapter(newOpenGuard({ dir: fspath.newAbs(at("cx")) }));

    for (const modelName of modelNames) {
      console.log(`== ${modelName}`);
      const judge = (name: string, ok: boolean, detail: unknown = "") =>
        check(`${modelName}: ${name}`, ok, ok ? "" : JSON.stringify(detail));
      const api = fakeApi(cases);
      servers.push(api.server);
      await listen(api.server, 0);
      const { port } = api.server.address() as AddressInfo;
      // ログインの要らない接続先を、利用者が自分で設定した形
      writeFileSync(
        at("home", "config.toml"),
        `model = "${modelName}"
model_provider = "probe"

[model_providers.probe]
name = "probe"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
env_key = "PROBE_KEY"
`,
      );
      const choice = new model.Choice({ ai: "openai", model: undefined, effort: "" });
      const start = async (over: Partial<StartOptions> = {}): Promise<Talk> => {
        const p = await adapter.start(await adapter.prepare({ ...opts, choice, tools: [wsMsg], ...over }));
        procs.push(p);
        return new Talk(p);
      };
      // 道具の呼び出しと結果の組。記録がちょうど 1 組でなければ undefined
      const toolOf = (evs: readonly timeline.Event[]) => {
        const uses = evs.filter((e) => e.kind === "tool_use");
        const ends = evs.filter((e) => e.kind === "tool_result");
        const [use] = uses;
        const [end] = ends;
        if (use === undefined || end === undefined || uses.length > 1 || ends.length > 1) return undefined;
        return use.toolUseID === end.toolUseID
          ? { name: use.toolName, input: JSON.stringify(use.input), output: end.output, isError: end.isError }
          : undefined;
      };
      const made = (f: string) => existsSync(path.join(wt, f));

      const catalog = await adapter.catalog({ ...opts, choice });
      judge("モデルの一覧が取れる", (catalog?.models.length ?? 0) > 0, catalog);

      const talk = await start();
      let evs = await talk.turn("shell");
      let tool = toolOf(evs);
      judge("シェルが動く", made("shell.txt"), evs);
      judge(
        "シェルが記録に残る",
        tool?.name === "Bash" && tool.input.includes("echo done-") && tool.output.includes("done-2") && !tool.isError,
        evs,
      );
      judge(
        "応答が記録に残る",
        evs.some((e) => e.kind === "message" && e.text === "done"),
        evs,
      );
      evs = await talk.turn("patch");
      tool = toolOf(evs);
      judge("パッチが動く", made("patch.txt"), evs);
      judge("パッチが記録に残る", tool?.name === "apply_patch" && !tool.isError, evs);
      evs = await talk.turn("ws");
      tool = toolOf(evs);
      judge("ws_msg が届く", received.at(-1) === "first", evs);
      judge("ws_msg が記録に残る", tool?.name === "mcp__tsumugi__ws_msg" && tool.output === "届いた first", evs);

      evs = await talk.turn("patch-outside");
      tool = toolOf(evs);
      judge("担当の外へのパッチを断る", !existsSync(at("outside", "patch.txt")), evs);
      judge(
        "断ったパッチが、理由と一緒に記録に残る",
        tool?.name === "apply_patch" &&
          tool.input.includes("outside/patch.txt") &&
          tool.isError &&
          tool.output.startsWith("tsumugi: "),
        evs,
      );
      evs = await talk.turn("branch");
      tool = toolOf(evs);
      judge(
        "断ったシェルが、理由と一緒に記録に残る",
        tool?.name === "Bash" &&
          tool.input.includes("git switch -c other") &&
          tool.isError &&
          tool.output.startsWith("tsumugi: "),
        evs,
      );
      evs = await talk.turn("sandbox-write");
      judge("サンドボックスが担当の外への書き込みを止める", !existsSync(at("outside", "a.txt")), evs);
      judge("止まった書き込みが、失敗として記録に残る", toolOf(evs)?.isError === true, evs);
      judge("許可確認が出ない", !talk.events.some((e) => e.kind === "permission_request"));

      const session = talk.events.find((e) => e.kind === "session");
      await talk.stop();
      judge("止めてもエラーが残らない", !talk.events.some((e) => e.kind === "error"), talk.events.at(-1));
      if (session === undefined) throw new Error("会話の ID が届いていません");

      const again = await start({ resume: newSessionID(session.sessionID) });
      evs = await again.turn("ws-again");
      judge(
        "同じ会話の続きになる",
        evs.some((e) => e.kind === "session" && e.sessionID === session.sessionID),
        evs,
      );
      judge("再開したあとも ws_msg が届く", received.at(-1) === "second", evs);
      await again.stop();
      note("呼べなかった道具", [...api.missing]);
      judge("どの道具も呼べる", api.missing.size === 0, [...api.missing]);
      for (const f of ["shell.txt", "patch.txt"]) rmSync(path.join(wt, f), { force: true });
    }
  } finally {
    for (const p of procs) p.kill();
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
    rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

const logFile = path.join(tmpdir(), "tsumugi-codex-talk-smoke.log");
try {
  await main();
} catch (e) {
  check("最後まで流れる", false, String(e));
}
writeFileSync(
  logFile,
  `${results.map((r) => `${r.ok ? "PASS" : "FAIL"} ${r.name} ${r.detail}`).join("\n")}\n\n${log.join("\n")}\n`,
);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} 件 PASS、${failed} 件 FAIL\nログ: ${logFile}`);
process.exit(failed === 0 ? 0 : 1);
