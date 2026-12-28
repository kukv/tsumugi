import { afterEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { FromServer, Messages, Requests } from "./server";

// E2E の子プロセス(server.ts)が、画面の代わりに標準入出力で話せることを確かめる。画面を通す確かめは frontend/e2e が持つ。

type Value<M extends keyof Requests> = Extract<Requests[M]["response"], { ok: true }>["value"];

// 子の起動と git の起動が遅い Windows の CI に合わせる
const timeout = 60_000;

let dir = "";
let child: ChildProcess | undefined;
let exited: Promise<number | null> = Promise.resolve(null);

afterEach(async () => {
  child?.kill();
  await exited;
  child = undefined;
  // Windows では、終わった直後のプロセスがファイルをつかんでいることがある
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// start は子を起こし、ready を待って、要求の送り方とメッセージの待ち方を返す。
async function start() {
  // Windows の 8.3 の名前と macOS の /var のリンクを、本体が返すパスとそろえる
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-e2e-")));
  const c = spawn(process.execPath, [path.join(import.meta.dir, "server.ts"), dir], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child = c;
  let stderr = "";
  c.stderr.setEncoding("utf8").on("data", (s: string) => {
    stderr += s;
  });

  // 子が終わったら、待っているものを全部、子の標準エラーを添えて落とす
  const died = Promise.withResolvers<never>();
  died.promise.catch(() => {});
  exited = new Promise((resolve) => {
    c.on("close", (code) => {
      died.reject(new Error(`子が終わった(${code}):\n${stderr}`));
      resolve(code);
    });
  });

  const ready = Promise.withResolvers<void>();
  const answers = new Map<number, (response: unknown) => void>();
  const messages: { message: keyof Messages; payload: unknown }[] = [];
  let arrived = () => {};
  createInterface({ input: c.stdout }).on("line", (line) => {
    const got = JSON.parse(line) as FromServer;
    if ("ready" in got) ready.resolve();
    else if ("id" in got) answers.get(got.id)?.(got.response);
    else {
      messages.push(got);
      arrived();
    }
  });
  await Promise.race([ready.promise, died.promise]);

  let lastID = 0;
  // request は要求を送り、成功の値を返す。失敗の結果なら投げる。
  const request = async <M extends keyof Requests>(method: M, params: Requests[M]["params"]): Promise<Value<M>> => {
    const id = ++lastID;
    const answer = new Promise<unknown>((resolve) => answers.set(id, resolve));
    c.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    const response = (await Promise.race([answer, died.promise])) as Requests[M]["response"];
    if (!response.ok) throw new Error(`${method}: ${response.error.message}\n${stderr}`);
    return response.value as Value<M>;
  };
  // waitFor は name のメッセージのうち、中身が payload のものが届くまで待つ。
  const waitFor = async <K extends keyof Messages>(name: K, payload: Messages[K]) => {
    while (!messages.some((m) => m.message === name && Bun.deepEquals(m.payload, payload))) {
      const next = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      await Promise.race([next, died.promise]);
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

    close();
    expect(await exited).toBe(0);
  },
  timeout,
);
