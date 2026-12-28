// E2E の子プロセスの入口。compose() で組み立てた本物のバックエンドを、Electrobun の代わりに標準入出力でつなぐ。
// 使い方: bun backend/server.ts <一時ディレクトリ> [フォルダ選びが順に返すパス...]
//
// 1 行に 1 つの JSON を送り合う。標準出力はこれだけに使い、console は標準エラーへ流す。
// 標準入力が閉じたら片づけて終わる。同じディレクトリでもう一度起こせば、前の状態から続く。
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as fspath from "../../backend/src/domain/fspath/fspath";
import { run } from "../../backend/src/infra/proc/proc";
import { compose, type Host, type System } from "../../backend/src/main/compose";
import type { TsumugiRPC } from "../../backend/src/rpc/schema";
import { fakeClaude } from "./claude";
import { onLines } from "./lines";

export type Requests = TsumugiRPC["bun"]["requests"];
export type Messages = TsumugiRPC["webview"]["messages"];
export type ToServer = { id: number; method: keyof Requests; params: unknown };
export type FromServer =
  | { ready: true }
  | { id: number; response: unknown }
  | { message: keyof Messages; payload: unknown };

function write(line: FromServer): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

// isolate は利用者のホームと git の設定に触れないようにする。git はこのプロセスの環境変数を継ぐ。
// git のフックから流すと GIT_DIR などが付いていて、git -C より優先されて利用者のリポに書いてしまうので、先に全部消す。
function isolate(dir: string): void {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT_|XDG_CONFIG_HOME$)/i.test(key)) delete process.env[key];
  }
  const gitConfig = path.join(dir, "gitconfig");
  writeFileSync(gitConfig, "");
  Object.assign(process.env, {
    HOME: dir,
    USERPROFILE: dir,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
  });
}

async function git(...args: string[]): Promise<void> {
  const { code, stderr } = await run("git", args);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
}

// createRepo は、裸の origin を持ち、コミットが 1 つあるリポを作る。
async function createRepo(origin: string, repo: string): Promise<void> {
  await git("init", "--bare", "-b", "main", origin);
  await git("init", "-b", "main", repo);
  const author = ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com"];
  await git("-C", repo, ...author, "commit", "--allow-empty", "-m", "最初のコミット");
  await git("-C", repo, "remote", "add", "origin", origin);
  await git("-C", repo, "push", "-u", "origin", "main");
  await git("-C", repo, "remote", "set-head", "origin", "main");
}

// fakeHost は Electrobun の偽物。画面へのメッセージは標準出力に流し、フォルダ選びは picks を順に返す。
function fakeHost(picks: string[]): Host {
  return {
    notifications: { showNotification: (o) => o.id, onNotificationClick: () => () => {} },
    dock: { setBadge: () => true },
    focused: () => true,
    bringToFront: () => {},
    send: (message, payload) => write({ message, payload }),
    pickFolder: async () => picks.splice(0, 1),
    openExternal: () => true,
    openPath: () => true,
  };
}

function fakeSystem(support: string): System {
  return {
    startLog: () => {},
    importEnv: async () => {},
    appSupportDir: () => fspath.newAbs(support),
    ghqRoot: async () => fspath.zeroAbs,
    cli: fakeClaude,
    checkVersion: async () => ({ warning: "" }),
  };
}

const [dir, ...picks] = process.argv.slice(2);
if (dir === undefined) throw new Error("一時ディレクトリを引数で渡してください");
console.log = console.info = console.debug = console.error;
isolate(dir);
const repo = path.join(dir, "repos", "app");
if (!existsSync(repo)) await createRepo(path.join(dir, "origin.git"), repo);
mkdirSync(path.join(dir, "workspaces"), { recursive: true });

const app = await compose(fakeHost(picks), fakeSystem(path.join(dir, "support")));
app.start();
write({ ready: true });

// 本物の RPC と同じく、前の要求の返事を待たずに次を受ける。受け手は投げない
const answer = async ({ id, method, params }: ToServer): Promise<void> => {
  const handler = app.handlers[method] as (params: unknown) => Promise<unknown>;
  write({ id, response: await handler(params) });
};
onLines(process.stdin, (line) => void answer(JSON.parse(line) as ToServer));
await new Promise((resolve) => process.stdin.on("end", resolve));

await app.shutdown.run();
process.exit(0);
