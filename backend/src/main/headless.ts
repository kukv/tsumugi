import pkg from "../../package.json";
// 画面なしの入口。WSL の中で動き、Windows の tsumugi と標準入出力でつながる。
// 使い方: tsumugi-headless <読ませない場所>(Windows の鍵の置き場所を、WSL の中から見たパス)
// 入力が閉じたら、エージェントを止めて終わる。
import type { Channel } from "../app/remote/channel";
import type { Clock } from "../app/remote/deps";
import { Receipts } from "../app/remote/receipts";
import { serveTrusted } from "../app/remote/serve";
import type { Adapter } from "../app/session/cli";
import { errorText, ValidationError } from "../domain/errors";
import * as fspath from "../domain/fspath/fspath";
import { ClaudeAdapter } from "../infra/agent/claude/adapter";
import * as config from "../infra/config/config";
import { acquire } from "../infra/lock/lock";
import { missingTools } from "../infra/shellenv/shellenv";
import { openStdio } from "../infra/stdio/stdio";
import { type Core, composeCore, realSystem } from "./core";
import { coreEndpoint } from "./remote/endpoint";

// 前に起動したものの片づけ(上限 10 秒)を待つ上限。
const lockTimeoutMs = 20_000;
// 終えるとき、組み立ての途中のものと、一覧を取るための claude が止まるのを待つ上限。
const settleTimeoutMs = 5000;

const clock: Clock = {
  now: () => new Date(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

const closing = new AbortController();
let core: Core | undefined;
let release: (() => void) | undefined;
let finishing = false;

// 標準出力には通信だけを流すので、ログより先に開く
const stdio = openStdio();
const closed = new Promise<void>((resolve) => stdio.onClose(resolve));
// 閉じたことはこの入口も知りたいので、受け手を 1 つしか結べない stdio をそのまま渡さない
const channel: Channel = {
  send: (text) => stdio.send(text),
  onMessage: (cb) => stdio.onMessage(cb),
  onClose: (cb) => void closed.then(cb),
  close: () => stdio.close(),
};
// 相手が先に終わると標準エラーにも書けなくなるが、片づけは続ける
process.stderr.on("error", () => {});

const running = run();
void closed.then(() => finish(0));
for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.on(signal, () => void finish(0));
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (e: unknown) => {
    console.error("予期しない失敗のため、tsumugi を終えます", { event, err: errorText(e) });
    void finish(1);
  });
}
running.catch((e: unknown) => {
  if (!closing.signal.aborted) console.error("tsumugi を起動できません", { err: errorText(e) });
  void finish(1);
});

async function run(): Promise<void> {
  const secret = process.argv[2] ?? "";
  if (!fspath.isAbs(secret)) throw new ValidationError("読ませない場所を、絶対パスで渡してください");
  release = await acquire(config.appSupportDir().join("headless.lock").toString(), lockTimeoutMs, closing.signal);
  core = await composeCore({
    ...realSystem(),
    missingTools: () => missingTools(),
    hostGit: true,
    cli: stoppable(new ClaudeAdapter(undefined, undefined, undefined, () => [config.remoteDir(), secret])),
  });
  if (closing.signal.aborted) return;
  core.start();
  stdio.ready();
  await serveTrusted(channel, {
    endpoint: coreEndpoint(core),
    receipts: new Receipts(clock),
    clock,
    greeting: { version: pkg.version, boot: crypto.randomUUID() },
  });
}

// stoppable は、一覧と使用率を取るためだけの claude も、終えるときに止まるようにする(エージェントの claude は Shutdown が止める)。
function stoppable(cli: Adapter): Adapter {
  const until = (signal?: AbortSignal): AbortSignal =>
    signal === undefined ? closing.signal : AbortSignal.any([signal, closing.signal]);
  return {
    prepare: (opts, signal) => cli.prepare(opts, signal),
    start: (opts, signal) => cli.start(opts, signal),
    catalog: (opts, signal) => cli.catalog(opts, until(signal)),
    planUsage: (opts, signal) => cli.planUsage(opts, until(signal)),
  };
}

// finish は片づけてから終わる。1 回だけ流し、投げない。
async function finish(code: number): Promise<void> {
  if (finishing) return;
  finishing = true;
  closing.abort(new Error("tsumugi を終えます"));
  // 組み立ての途中なら、できてから片づける(エージェントはまだ動いていない)
  if (core === undefined) await settled(running);
  await Promise.all([core?.shutdown.run(), settled(core?.refreshed)]);
  release?.();
  process.exit(code);
}

// settled は p が終わるのを、上限まで待つ。
async function settled(p: Promise<void> | undefined): Promise<void> {
  await Promise.race([p?.catch(() => {}), new Promise((r) => setTimeout(r, settleTimeoutMs))]);
}
