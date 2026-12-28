import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { onLines } from "./lines";
import type { FromServer, Messages, Requests } from "./server";

// E2E の子プロセス(server.ts)が、画面の代わりに標準入出力で話せることを確かめる。画面を通す確かめは frontend/e2e が持つ。

type Value<M extends keyof Requests> = Extract<Requests[M]["response"], { ok: true }>["value"];

// 子の起動と git の起動が遅い Windows の CI に合わせる
const timeout = 60_000;

let dir = "";
let child: ChildProcess | undefined;
let exited: Promise<number | null> = Promise.resolve(null);

beforeEach(() => {
  // Windows の 8.3 の名前と macOS の /var のリンクを、本体が返すパスとそろえる
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-e2e-")));
});

afterEach(async () => {
  child?.kill();
  await exited;
  child = undefined;
  // Windows では、終わった直後のプロセスがファイルをつかんでいることがある
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// start は子を起こし、ready を待って、要求の送り方とメッセージの待ち方を返す。env は子に足す環境変数。
async function start(env: Record<string, string> = {}) {
  const c = spawn(process.execPath, [path.join(import.meta.dir, "server.ts"), dir], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child = c;
  let stderr = "";
  c.stderr.setEncoding("utf8").on("data", (s: string) => {
    stderr += s;
  });

  // 子が終わるか JSON でない行を出したら、待っているものを全部、子の標準エラーを添えて落とす
  const failed = Promise.withResolvers<never>();
  failed.promise.catch(() => {});
  exited = new Promise((resolve) => {
    c.on("close", (code) => {
      failed.reject(new Error(`子が終わった(${code}):\n${stderr}`));
      resolve(code);
    });
  });

  const ready = Promise.withResolvers<void>();
  const answers = new Map<number, (response: unknown) => void>();
  const messages: { message: keyof Messages; payload: unknown }[] = [];
  let arrived = () => {};
  onLines(c.stdout, (line) => {
    let got: FromServer;
    try {
      got = JSON.parse(line) as FromServer;
    } catch {
      failed.reject(new Error(`標準出力に JSON でない行があります: ${line}\n${stderr}`));
      return;
    }
    if ("ready" in got) ready.resolve();
    else if ("id" in got) answers.get(got.id)?.(got.response);
    else {
      messages.push(got);
      arrived();
    }
  });
  await Promise.race([ready.promise, failed.promise]);

  let lastID = 0;
  // request は要求を送り、成功の値を返す。失敗の結果なら投げる。
  const request = async <M extends keyof Requests>(method: M, params: Requests[M]["params"]): Promise<Value<M>> => {
    const id = ++lastID;
    const answer = new Promise<unknown>((resolve) => answers.set(id, resolve));
    c.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    const response = (await Promise.race([answer, failed.promise])) as Requests[M]["response"];
    if (!response.ok) throw new Error(`${method}: ${response.error.message}\n${stderr}`);
    return response.value;
  };
  // waitFor は中身が payload の name のメッセージが届くまで待ち、そこまでに届いたものを捨てる(次は、そのあとに届くものを待つ)。
  const waitFor = async <K extends keyof Messages>(name: K, payload: Messages[K]) => {
    for (;;) {
      const at = messages.findIndex((m) => m.message === name && Bun.deepEquals(m.payload, payload));
      if (at !== -1) {
        messages.splice(0, at + 1);
        return;
      }
      const next = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      await Promise.race([next, failed.promise]);
    }
  };
  return { request, waitFor, close: () => c.stdin.end() };
}

test(
  "初回の設定から送信まで通り、標準入力を閉じると片づけて終わる",
  async () => {
    const { request, waitFor, close } = await start();
    expect((await request("settings", undefined)).ready).toBe(false);

    await request("saveLocations", {
      input: { repoRoots: [path.join(dir, "repos")], workspaceRoot: path.join(dir, "workspaces") },
    });
    await request("createWorkspace", { name: "work" });
    const [repo] = await request("repos", undefined);
    const task = await request("createTask", {
      input: { workspace: "work", name: "挨拶", repos: [{ repo: repo?.path ?? "", base: "" }], firstMessage: "" },
    });
    const lead = task.agents[0];
    if (lead === undefined) throw new Error("リードがいない");
    // 本物の git が、裸の origin を持つリポから worktree を作っている
    expect(existsSync(path.join(lead.worktree, "app", ".git"))).toBe(true);

    await request("send", { agentId: lead.id, text: "こんにちは", attachments: [] });
    await waitFor("agentStatus", { agentId: lead.id, status: "idle" });
    const items = await request("timeline", { agentId: lead.id });
    expect(items.map((i) => [i.role, i.text])).toEqual([
      ["user", "こんにちは"],
      ["assistant", "受け取りました: こんにちは"],
    ]);

    // U+2028 は JSON の文字列にそのまま入る。行の区切りと取り違えない
    await request("send", { agentId: lead.id, text: "1 行目\u20282 行目", attachments: [] });
    await waitFor("agentStatus", { agentId: lead.id, status: "idle" });
    const last = (await request("timeline", { agentId: lead.id })).at(-1);
    expect(last?.text).toBe("受け取りました: 1 行目\u20282 行目");

    close();
    expect(await exited).toBe(0);
  },
  timeout,
);

test(
  "GIT_DIR を継いでも、その先のリポに触れない",
  async () => {
    const outside = path.join(dir, "outside");
    // このテストも git のフックから流れることがあるので、継いだ GIT_* を外して作る
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));
    expect(spawnSync("git", ["init", outside], { env, windowsHide: true }).status).toBe(0);
    const gitDir = path.join(outside, ".git");
    // コミットすれば objects と refs に、remote を足せば config に出る
    const state = () => ({
      files: readdirSync(gitDir, { recursive: true, encoding: "utf8" }).sort(),
      config: readFileSync(path.join(gitDir, "config"), "utf8"),
    });
    const before = state();

    await start({ GIT_DIR: gitDir });
    expect(state()).toEqual(before);
    // 代わりに、一時ディレクトリの中に自分のリポを作っている
    expect(existsSync(path.join(dir, "repos", "app", ".git"))).toBe(true);
  },
  timeout,
);
