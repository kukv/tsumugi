// WSL を使えるようにする前に、Windows の実機で確かめる道具。配布物には入れない。
// 使い方(PowerShell): .\wsl-check.exe [--distro <名前>] [--minutes <分>]
// 同じフォルダに、同じ版の Linux 用の実行ファイル(wsl-check-linux-x64)を置いておく。
// tsumugi の状態にも、利用者のリポジトリにも触れない。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Channel } from "../src/app/remote/channel";
import { errorText } from "../src/domain/errors";
import { maxMessage, openStdio } from "../src/infra/stdio/stdio";
import { headlessCommand, listDistros, WslDialer } from "../src/infra/wsl/wsl";

// WSL の中で動くときの印。
const inside = "--inside";
// 1 往復を待つ上限。
const replyTimeout = 120_000;
// 長い接続のあいだに往復する間隔。
const beatEvery = 15_000;

// 中の側: 届いた 1 通をそのまま返す。
function echo(): void {
  const ch = openStdio();
  ch.onMessage((text) => ch.send(text));
  ch.ready();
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
    options: { distro: { type: "string" }, minutes: { type: "string", default: "10" } },
  });
  const minutes = Number(values.minutes);
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error("--minutes には分を数で渡してください");
  const distro = values.distro ?? (await listDistros())[0];
  if (distro === undefined) throw new Error("WSL 2 のディストリビューションがありません");
  console.log(`${distro} で確かめます。長い接続は ${minutes} 分です。`);

  const exe = path.join(path.dirname(process.execPath), "wsl-check-linux-x64");
  const secret = mkdtempSync(path.join(tmpdir(), "tsumugi-wsl-check-"));
  const dialer = new WslDialer({ distro, command: headlessCommand(exe, secret, inside) });
  try {
    let ch: Channel | undefined;
    const from = performance.now();
    const started = await step("起動", async () => {
      ch = await dialer.dial();
      return `${((performance.now() - from) / 1000).toFixed(1)} 秒`;
    });
    if (!started || ch === undefined) return false;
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
    rmSync(secret, { recursive: true, force: true });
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
  echo();
} else {
  let ok = false;
  try {
    ok = await outside();
  } catch (e) {
    console.log(`NG  ${errorText(e)}`);
  }
  console.log(ok ? "全部通りました。" : "通らなかったものがあります。");
  process.exit(ok ? 0 : 1);
}
