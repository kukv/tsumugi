// テストごとに、本物のバックエンドを同じプロセスで起こし、WebKit で開いた画面とつなぐ。ポートは開かない。
// - 画面のファイルは page.route で dist から返す
// - 画面の要求は exposeFunction で受け、バックエンドからのメッセージは page.evaluate で画面へ渡す
import { type Page, test as base } from "@playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Request } from "../../frontend/src/api/electrobun";
import { createTempHome, isolatedEnv, removeTempHome } from "../temp-home";
import type { StartBackend } from "./backend";

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "../dist");
const origin = "http://app.test";

// 画面の URL に当たる dist のファイル。無ければ undefined
function distFile(url: string): string | undefined {
  const file = path.join(dist, decodeURIComponent(new URL(url).pathname));
  return existsSync(file) ? file : undefined;
}

// このプロセスの環境変数を env にそろえる(バックエンドと、それが起こす git と claude が継ぐ)
function replaceEnv(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
}

// dir は一時的なホーム、repo はその中のリポ。
// request は画面を通さずにバックエンドへ要求を送る。確かめたい操作の前の準備と、画面の操作では確かめられないこと(メッセージが届くか)にだけ使う。
// restart はバックエンドを片づけてから同じホームで起こし直し、画面を読み込み直す(アプリの再起動に当たる)
export type AppFixture = { page: Page; dir: string; repo: string; request: Request; restart: () => Promise<void> };

export const test = base.extend<{ app: AppFixture }>({
  app: async ({ page }, provide) => {
    const dir = createTempHome();
    const originalEnv = { ...process.env };
    let stop = async () => {};
    try {
      replaceEnv(isolatedEnv(dir));
      const { startBackend } = (await import(pathToFileURL(path.join(dist, "backend.mjs")).href)) as {
        startBackend: StartBackend;
      };
      // フォルダ選びは、初回の設定で聞かれる順に、リポジトリとワークスペースの置き場所を返す
      const picks = [path.join(dir, "repos"), path.join(dir, "workspaces")];
      const start = async () => {
        const backend = await startBackend({
          support: path.join(dir, "support"),
          claude: path.join(dist, "bin/claude"),
          pickFolder: async () => picks.splice(0, 1),
          // 読み込み直しの途中では届かない。読み込んだあとで画面が全部取り直すので捨ててよい
          send: (name, payload) => {
            page.evaluate(([n, p]) => window.e2eMessage?.(n, p), [name, payload] as const).catch(() => {});
          },
        });
        stop = () => backend.shutdown.run();
        return backend;
      };
      let backend = await start();
      const request: Request = (method, params) =>
        (backend.handlers[method] as (params: unknown) => Promise<never>)(params);

      await page.exposeFunction("e2eRequest", request);
      await page.route(`${origin}/**`, (route) => {
        const file = distFile(route.request().url());
        return file === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ path: file });
      });
      await page.goto(`${origin}/e2e/webkit/page.html`);
      await provide({
        page,
        dir,
        repo: path.join(dir, "repos", "app"),
        request,
        restart: async () => {
          await stop();
          backend = await start();
          await page.reload();
        },
      });
    } finally {
      await stop();
      replaceEnv(originalEnv);
      removeTempHome(dir);
    }
  },
});

export { expect } from "@playwright/test";
