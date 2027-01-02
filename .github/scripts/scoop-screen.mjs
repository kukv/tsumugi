// WebView2 のデバッグのポートにつなぎ、アプリの画面が出るまで待って、写真を残す。出なければ 1 で終わる(scoop-check.ps1 が使う)。
// 使い方: node scoop-screen.mjs <ポート> <写真のファイル>
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [port, file] = process.argv.slice(2);
// まっさらな環境では、最初の起動がとても遅いことがある
const deadline = Date.now() + 120_000;

// call は画面に CDP の命令を 1 つ送り、答えを返す。
async function call(url, method, params = {}) {
  const socket = new WebSocket(url);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} の答えが無い`)), 10_000);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
      socket.onerror = () => reject(new Error("画面につなげない"));
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      };
    });
  } finally {
    socket.close();
  }
}

// main は初回の設定の画面とふだんの画面にあり、読み込み中とエラーの表示には無い
const expression = `({ shown: (document.querySelector("main")?.getClientRects().length ?? 0) > 0, text: document.body?.innerText ?? "" })`;

let last = "ポートが開かない";
let page;
let shown = false;
while (!shown && Date.now() < deadline) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
    page = (await response.json()).find((target) => target.type === "page")?.webSocketDebuggerUrl;
    if (page === undefined) throw new Error("画面がまだ無い");
    const { result } = await call(page, "Runtime.evaluate", { expression, returnByValue: true });
    shown = result.value.shown;
    last = result.value.text;
  } catch (e) {
    last = String(e);
  }
  if (!shown) await sleep(500);
}
console.log(`${shown ? "画面が出た" : "画面が出ない"}:\n${last}`);
try {
  const { data } = await call(page, "Page.captureScreenshot");
  writeFileSync(file, Buffer.from(data, "base64"));
} catch (e) {
  console.log(`写真を残せない: ${String(e)}`);
}
process.exit(shown ? 0 : 1);
