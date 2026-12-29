// WSL を使えるようにする前に、Windows の実機で確かめる道具。配布物には入れない。
// 使い方(PowerShell。wsl-check.exe と wsl-check-linux-x64 と wsl-check.js を同じフォルダに置き、そこで流す):
//   $env:BUN_BE_BUN='1'; .\wsl-check.exe .\wsl-check.js            wsl.exe の標準入出力の往復と長い接続(--minutes <分>)
//   $env:BUN_BE_BUN='1'; .\wsl-check.exe .\wsl-check.js --sandbox  サンドボックス、偽の鍵への道、git、claude(利用枠を少し使う)
//   $env:BUN_BE_BUN='1'; .\wsl-check.exe .\wsl-check.js --git      署名付きのコミット、push、PR(GitHub に試し用のリポを作る)
//   WSL が複数あるときは --distro <名前>
// 2 つの実行ファイルは Bun の代わりに使うだけで(BUN_BE_BUN)、確かめの中身は wsl-check.js にある。直したときは js だけを差し替える。
// tsumugi の状態にも、今ある利用者のリポジトリにも触れない。
import { mkdirSync, mkdtempSync, appendFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Channel } from "../src/app/remote/channel";
import { errorText } from "../src/domain/errors";
import { run } from "../src/infra/proc/proc";
import { maxMessage, openStdio } from "../src/infra/stdio/stdio";
import { listDistros, WslDialer } from "../src/infra/wsl/wsl";
import { checkGit, gitTimeout } from "./wsl-check-git";
import {
  checkSandbox,
  type FromWindows,
  keyFile,
  longestSeconds,
  mark,
  redact,
  waitSeconds,
} from "./wsl-check-sandbox";

// WSL の中で動くときの印。
const inside = "--inside";
// 1 往復を待つ上限。
const replyTimeout = 120_000;
// 長い接続のあいだに往復する間隔。
const beatEvery = 15_000;

// サンドボックスの確かめが終わった印。
const finished = "END";
// サンドボックスの確かめの全体を待つ上限。中の段の上限の合計に、余りを足す。
const sandboxTimeout = (longestSeconds + 60) * 1000;

// 自分が Bun の代わりに動かされた印を、このあと起動するもの(claude も Bun の実行ファイル)に継がせない。
delete process.env["BUN_BE_BUN"];

// insideCommand は、WSL の中で js を動かすコマンドを返す。headlessCommand と同じ組み方で、js の分だけ違う。
function insideCommand(exe: string, js: string, secret: string, ...args: readonly string[]): string[] {
  const script =
    "IFS=; set -f; e=$(wslpath -a $1) && j=$(wslpath -a $2) && s=$(wslpath -a $3) && shift 3 && export BUN_BE_BUN=1 && exec $e $j $s $@";
  return ["/bin/sh", "-c", script, "check", ...[exe, js, secret].map((p) => p.replaceAll("\\", "/")), ...args];
}

// 中の側: 届いた 1 通をそのまま返すか、サンドボックスを確かめて結果を 1 行ずつ送る。
function serve(): void {
  const ch = openStdio();
  ch.onMessage((text) => {
    const git = process.argv.includes("--git");
    if (!git && !process.argv.includes("--sandbox")) {
      ch.send(text);
      return;
    }
    // 想定外の失敗でも、そこまでの結果を残して終わる
    const say = (line: string) => ch.send(line);
    void (git ? checkGit(say) : checkSandbox(process.argv[2] ?? "", JSON.parse(text) as FromWindows, say))
      .catch((e) => ch.send(redact(`NG  確かめの途中で失敗しました: ${errorText(e)}`)))
      .then(() => ch.send(finished));
  });
  // Windows の側が先に終わったら、確かめの途中でも終わる
  ch.onClose(() => process.exit(0));
  ch.ready();
}

// fromWindows は、中の側に渡すものを Windows で調べる。短い名前を調べられなければ、元のパスのままにする。
async function fromWindows(key: string, wait: number): Promise<FromWindows> {
  const cmd = path.join(process.env["SystemRoot"] ?? "", "System32", "cmd.exe");
  let short = "";
  try {
    const r = await run(cmd, ["/d", "/c", "for", "%I", "in", `(${key})`, "do", "@echo", "%~sI"], {
      signal: AbortSignal.timeout(10_000),
    });
    short = r.stdout.trim();
  } catch (e) {
    console.log(`--  短い名前を調べられません: ${errorText(e)}`);
  }
  return { cmd, short: short === "" ? key : short, drive: path.parse(key).root.slice(0, 2), wait };
}

// sandboxed は中の側に確かめを頼み、届いた行を出す。NG が無ければ true。
async function sandboxed(ch: Channel, w: FromWindows, timeout: number): Promise<boolean> {
  let ok = true;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("確かめが終わりません")), timeout);
    ch.onClose(() => reject(new Error("途中で切れました")));
    ch.onMessage((line) => {
      if (line === finished) {
        clearTimeout(timer);
        resolve();
        return;
      }
      if (line.startsWith("NG")) ok = false;
      console.log(line);
    });
    ch.send(JSON.stringify(w));
  });
  return ok;
}

// roundTrips は、1 通を送り、同じものが返るまでの秒数を返す関数を作る。違うものが返るか、返らなければ投げる。
function roundTrips(ch: Channel): (text: string) => Promise<number> {
  let got: ((text: string) => void) | undefined;
  let lost: ((e: Error) => void) | undefined;
  let closed = false;
  ch.onMessage((text) => got?.(text));
  ch.onClose(() => {
    closed = true;
    lost?.(new Error("途中で切れました"));
  });
  return async (text) => {
    if (closed) throw new Error("もう切れています");
    const from = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const back = await new Promise<string>((resolve, reject) => {
        got = resolve;
        lost = reject;
        timer = setTimeout(() => reject(new Error("返事がありません")), replyTimeout);
        ch.send(text);
      });
      if (back !== text) throw new Error("返ってきた中身が違います");
    } finally {
      clearTimeout(timer);
    }
    return (performance.now() - from) / 1000;
  };
}

// 確かめを 1 つ流して結果を出す。落ちても続け、通ったかを返す。
async function step(name: string, fn: () => Promise<string>): Promise<boolean> {
  try {
    console.log(`OK  ${name}: ${await fn()}`);
    return true;
  } catch (e) {
    console.log(`NG  ${name}: ${errorText(e)}`);
    return false;
  }
}

async function outside(): Promise<boolean> {
  const { values } = parseArgs({
    options: {
      distro: { type: "string" },
      minutes: { type: "string", default: "10" },
      sandbox: { type: "boolean", default: false },
      git: { type: "boolean", default: false },
      // 台本の待つ秒数(道具の確かめのため)
      wait: { type: "string", default: `${waitSeconds}` },
    },
  });
  const minutes = Number(values.minutes);
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error("--minutes には分を数で渡してください");
  const distro = values.distro ?? (await listDistros())[0];
  if (distro === undefined) throw new Error("WSL 2 のディストリビューションがありません");
  const about = values.git
    ? "GitHub に非公開の試し用のリポを 1 つ作ります。5〜10 分です。"
    : values.sandbox
      ? `最長で ${Math.ceil(longestSeconds / 60)} 分です(段ごとの上限の合計)。`
      : `長い接続は ${minutes} 分です。`;
  console.log(`${distro} で確かめます。${about}`);

  const exe = path.join(path.dirname(process.execPath), "wsl-check-linux-x64");
  const js = path.join(path.dirname(process.execPath), "wsl-check.js");
  const base = mkdtempSync(path.join(tmpdir(), "tsumugi-wsl-check-"));
  // 本物の鍵の置き場所と同じ名前にし、中身は偽物を置く
  const secret = path.join(base, "dev.kukv.tsumugi", "remote");
  mkdirSync(secret, { recursive: true });
  writeFileSync(path.join(secret, keyFile), mark);
  // 鍵でないファイルも、ドライブごと読めないことを見る
  writeFileSync(path.join(base, "plain.txt"), mark);
  const command = insideCommand(
    exe,
    js,
    secret,
    inside,
    ...(values.git ? ["--git"] : values.sandbox ? ["--sandbox"] : []),
  );
  const dialer = new WslDialer({ distro, command });
  try {
    let ch: Channel | undefined;
    const from = performance.now();
    const started = await step("起動", async () => {
      ch = await dialer.dial();
      return `${((performance.now() - from) / 1000).toFixed(1)} 秒`;
    });
    if (!started || ch === undefined) return false;
    if (values.git || values.sandbox) {
      try {
        const w = await fromWindows(path.join(secret, keyFile), Number(values.wait));
        return await sandboxed(ch, w, values.git ? gitTimeout : sandboxTimeout);
      } finally {
        ch.close();
        await dialer.ended();
      }
    }
    const trip = roundTrips(ch);
    // 日本語は UTF-8 で 3 バイト。上限ちょうどまで送る
    const big = (bytes: number) => "あ".repeat(Math.floor(bytes / 3)) + "a".repeat(bytes % 3);
    const steps: [string, () => Promise<string>][] = [
      ["27 MB の往復", async () => `${(await trip(big(27 * 1000 * 1000))).toFixed(1)} 秒`],
      ["64 MiB の往復", async () => `${(await trip(big(maxMessage))).toFixed(1)} 秒`],
      ["長い接続", () => hold(trip, minutes)],
      ["長い接続のあとの 27 MB の往復", async () => `${(await trip(big(27 * 1000 * 1000))).toFixed(1)} 秒`],
      [
        "閉じると終わる",
        async () => {
          const closing = performance.now();
          ch?.close();
          await dialer.ended();
          const s = (performance.now() - closing) / 1000;
          if (s > 5) throw new Error(`${s.toFixed(1)} 秒かかりました`);
          return `${s.toFixed(1)} 秒`;
        },
      ],
    ];
    let ok = true;
    for (const [name, fn] of steps) ok = (await step(name, fn)) && ok;
    return ok;
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

// hold は minutes 分のあいだ、小さい 1 通を往復し続ける。
async function hold(trip: (text: string) => Promise<number>, minutes: number): Promise<string> {
  const until = performance.now() + minutes * 60_000;
  let count = 0;
  let slowest = 0;
  while (performance.now() < until) {
    await new Promise((r) => setTimeout(r, Math.min(beatEvery, until - performance.now())));
    slowest = Math.max(slowest, await trip(`${count++}`));
  }
  return `${count} 回往復、いちばん遅い往復は ${slowest.toFixed(2)} 秒`;
}

if (process.argv.includes(inside)) {
  serve();
} else {
  // 送ってもらえるよう、画面に出すものをファイルにも残す(PowerShell の > は日本語を崩すことがある)
  const file = path.join(path.dirname(process.execPath), "wsl-check-result.txt");
  rmSync(file, { force: true });
  const { log } = console;
  console.log = (...args: unknown[]) => {
    const line = redact(args.join(" "));
    log(line);
    appendFileSync(file, `${line}\n`);
  };
  let ok = false;
  try {
    ok = await outside();
  } catch (e) {
    console.log(`NG  ${errorText(e)}`);
  }
  console.log(ok ? "全部通りました。" : "通らなかったものがあります。");
  console.log("同じものを wsl-check-result.txt に書きました。");
  process.exit(ok ? 0 : 1);
}
