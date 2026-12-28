// E2E の fixture。本物のバックエンドを子プロセス(backend/e2e/server.ts)で起こし、ポートを開かずに画面とつなぐ。
// - 画面のファイルは page.route で dist から返す
// - 画面の要求は exposeFunction で受けて子の標準入力へ、子からのメッセージは page.evaluate で画面へ渡す
import { type Page, test as base } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { TsumugiRPC } from "../../backend/src/rpc/schema";

type Messages = TsumugiRPC["webview"]["messages"];
// 子が送る 1 行(backend/e2e/server.ts の FromServer と同じ形)
type FromServer = { ready: true } | { id: number; response: unknown } | { message: keyof Messages; payload: unknown };
type OnMessage = (name: keyof Messages, payload: unknown) => void;

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const server = path.join(here, "../../backend/e2e/server.ts");
const origin = "http://app.test";

type Backend = {
  request(method: string, params: unknown): Promise<unknown>;
  // 標準入力を閉じ、子が片づけて終わるのを待つ。終了コードを返す
  stop(): Promise<number | null>;
};

// 子を起こし、ready を待つ。子が途中で終わったら、待っている要求を全部落とす
async function startBackend(args: string[], onMessage: OnMessage, onStderr: (s: string) => void): Promise<Backend> {
  const child = spawn("bun", [server, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.setEncoding("utf8").on("data", onStderr);
  // 終わった子へ書いたときの EPIPE は、下の exited で落とすので見ない
  child.stdin.on("error", () => {});
  const exited = new Promise<number | null>((resolve) => {
    child.on("error", (e) => {
      onStderr(`${e.message}\n`);
      resolve(null);
    });
    child.on("close", resolve);
  });
  const died = exited.then((code): never => {
    throw new Error(`バックエンドの子プロセスが終わりました(終了コード ${code})`);
  });
  died.catch(() => {});

  const answers = new Map<number, (response: unknown) => void>();
  const ready = new Promise<void>((resolve) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      const got = JSON.parse(line) as FromServer;
      if ("ready" in got) resolve();
      else if ("message" in got) onMessage(got.message, got.payload);
      else {
        answers.get(got.id)?.(got.response);
        answers.delete(got.id);
      }
    });
  });
  await Promise.race([ready, died]);

  let lastId = 0;
  return {
    request: (method, params) => {
      const id = ++lastId;
      const answer = new Promise((resolve) => answers.set(id, resolve));
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      return Promise.race([answer, died]);
    },
    stop: () => {
      child.stdin.end();
      return exited;
    },
  };
}

// 画面の URL に当たる dist のファイル。無ければ undefined
function distFile(url: string): string | undefined {
  const file = path.join(dist, decodeURIComponent(new URL(url).pathname));
  return existsSync(file) ? file : undefined;
}

// dir は子に渡した一時ディレクトリ、repo はその中のリポ。
// restart は子を終わらせてから同じディレクトリで起こし直し、画面を読み込み直す(アプリの再起動に当たる)
export type AppFixture = { page: Page; dir: string; repo: string; restart(): Promise<void> };

export const test = base.extend<{ app: AppFixture }>({
  app: async ({ page }, provide, testInfo) => {
    const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-e2e-")));
    let stderr = "";
    let opened = false;
    let backend: Backend | undefined;
    // フォルダ選びは、初回の設定で聞かれる順に、リポジトリとワークスペースの置き場所を返す
    const args = [dir, path.join(dir, "repos"), path.join(dir, "workspaces")];
    const start = () =>
      startBackend(
        args,
        (name, payload) => {
          // 読み込み直しの途中では届かない。読み込んだあとで画面が全部取り直すので捨ててよい
          page.evaluate(([n, p]) => window.e2eMessage?.(n, p), [name, payload] as const).catch(() => {});
        },
        (s) => {
          stderr += s;
        },
      );
    try {
      backend = await start();
      await page.exposeFunction("e2eRequest", (method: string, params: unknown) => backend?.request(method, params));
      await page.route(`${origin}/**`, (route) => {
        const file = distFile(route.request().url());
        return file === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ path: file });
      });
      await page.goto(`${origin}/e2e/index.html`);
      opened = true;
      await provide({
        page,
        dir,
        repo: path.join(dir, "repos", "app"),
        restart: async () => {
          const code = await backend?.stop();
          if (code !== 0) throw new Error(`バックエンドが片づけて終わりませんでした(終了コード ${code})`);
          backend = await start();
          await page.reload();
        },
      });
    } finally {
      await backend?.stop();
      // 開く前の失敗は、まだ testInfo.status に出ていない
      if (!opened || testInfo.status !== testInfo.expectedStatus) console.error(`バックエンドの標準エラー:\n${stderr}`);
      rmSync(dir, { recursive: true, force: true });
    }
  },
});

export { expect } from "@playwright/test";
