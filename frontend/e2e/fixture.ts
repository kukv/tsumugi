// E2E の fixture。本物のバックエンドを子プロセス(backend/testserver/server.ts)で起こし、ポートを開かずに画面とつなぐ。
// - 画面のファイルは page.route で dist から返す
// - 画面の要求は exposeFunction で受けて子の標準入力へ、子からのメッセージは page.evaluate で画面へ渡す
import { type Page, test as base } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TsumugiRPC } from "../../backend/src/rpc/schema";
import type { Request } from "../src/api/electrobun";

type Messages = TsumugiRPC["webview"]["messages"];
// 子が送る 1 行(backend/testserver/server.ts の FromServer と同じ形)
type FromServer = { ready: true } | { id: number; response: unknown } | { message: keyof Messages; payload: unknown };
type OnMessage = (name: keyof Messages, payload: unknown) => void;

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const server = path.join(here, "../../backend/testserver/server.ts");
const origin = "http://app.test";

// ready を待つ上限。テストの上限(playwright.config.ts)より短くし、固まっても下の片づけまで進ませる
const readyTimeoutMs = 30_000;
// 子が片づけて終わるのを待つ上限。子の側の片づけの上限(10 秒)より長くする
const stopTimeoutMs = 15_000;

type Backend = {
  ready: Promise<void>;
  request: Request;
  // 標準入力を閉じ、子が片づけて終わるのを待つ。上限を超えたら強制終了する。終了コードを返す(強制終了なら null)
  stop(): Promise<number | null>;
};

// 流れを "\n" だけで行に分ける(backend/testserver/lines.ts と同じもの。画面の側は backend の値を読めない)
function onLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let rest = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  });
}

// 子を起こす。ready の前でも止められるよう、待たずに返す
function startBackend(args: string[], onMessage: OnMessage, onStderr: (s: string) => void): Backend {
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

  // 子が終わるか JSON でない行を出したら、待っているものを全部落とす
  let fail: (e: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  failed.catch(() => {});
  void exited.then((code) => fail(new Error(`バックエンドの子プロセスが終わりました(終了コード ${code})`)));

  const answers = new Map<number, (response: never) => void>();
  const ready = new Promise<void>((resolve) => {
    onLines(child.stdout, (line) => {
      let got: FromServer;
      try {
        got = JSON.parse(line) as FromServer;
      } catch {
        onStderr(`標準出力の JSON でない行: ${line}\n`);
        fail(new Error(`バックエンドの標準出力に JSON でない行があります: ${line}`));
        return;
      }
      if ("ready" in got) resolve();
      else if ("message" in got) onMessage(got.message, got.payload);
      else {
        answers.get(got.id)?.(got.response as never);
        answers.delete(got.id);
      }
    });
  });
  const timer = setTimeout(
    () => fail(new Error(`バックエンドが ${readyTimeoutMs} ミリ秒待っても起動しませんでした`)),
    readyTimeoutMs,
  );

  let lastId = 0;
  return {
    ready: Promise.race([ready, failed]).finally(() => clearTimeout(timer)),
    request: (method, params) => {
      const id = ++lastId;
      const answer = new Promise<never>((resolve) => answers.set(id, resolve));
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      return Promise.race([answer, failed]);
    },
    stop: async () => {
      child.stdin.end();
      const timer = setTimeout(() => {
        onStderr("上限までに終わらないので強制終了します\n");
        child.kill("SIGKILL");
      }, stopTimeoutMs);
      const code = await exited;
      clearTimeout(timer);
      return code;
    },
  };
}

// 画面の URL に当たる dist のファイル。無ければ undefined
function distFile(url: string): string | undefined {
  const file = path.join(dist, decodeURIComponent(new URL(url).pathname));
  return existsSync(file) ? file : undefined;
}

// dir は子に渡した一時ディレクトリ、repo はその中のリポ。
// request は画面を通さずに子へ要求を送る。確かめたい操作の前の準備と、画面の操作では確かめられないこと(子からのメッセージが届くか)にだけ使う。
// restart は子を終わらせてから同じディレクトリで起こし直し、画面を読み込み直す(アプリの再起動に当たる)
export type AppFixture = { page: Page; dir: string; repo: string; request: Request; restart(): Promise<void> };

export const test = base.extend<{ app: AppFixture }>({
  app: async ({ page }, provide, testInfo) => {
    const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-e2e-")));
    let stderr = "";
    const onStderr = (s: string) => {
      stderr += s;
    };
    // 読み込み直しの途中では届かない。読み込んだあとで画面が全部取り直すので捨ててよい
    const onMessage: OnMessage = (name, payload) => {
      page.evaluate(([n, p]) => window.e2eMessage?.(n, p), [name, payload] as const).catch(() => {});
    };
    // フォルダ選びは、初回の設定で聞かれる順に、リポジトリとワークスペースの置き場所を返す
    const args = [dir, path.join(dir, "repos"), path.join(dir, "workspaces")];
    let backend = startBackend(args, onMessage, onStderr);
    const request: Request = (method, params) => backend.request(method, params);
    let opened = false;
    let closing = false;
    try {
      await backend.ready;
      await page.exposeFunction("e2eRequest", request);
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
        request,
        restart: async () => {
          const code = await backend.stop();
          if (code !== 0) throw new Error(`バックエンドが片づけて終わりませんでした(終了コード ${code})`);
          // 止めるのを待つあいだにテストが時間切れになると、下の片づけは古い子だけを止める。ここで起こすと残ってしまう
          if (closing) throw new Error("テストが終わったので、起動し直しません");
          backend = startBackend(args, onMessage, onStderr);
          await backend.ready;
          await page.reload();
        },
      });
    } finally {
      closing = true;
      // ここで投げると元の失敗が隠れるので、片づけの失敗は出すだけにする
      const code = await backend.stop();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch (e) {
        console.error("一時ディレクトリを消せません", e);
      }
      // 開く前の失敗は、まだ testInfo.status に出ていない
      if (!opened || code !== 0 || testInfo.status !== testInfo.expectedStatus) {
        console.error(`バックエンドの標準エラー(終了コード ${code}):\n${stderr}`);
      }
    }
  },
});

export { expect } from "@playwright/test";
