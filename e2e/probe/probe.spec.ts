// 一時の試し。マージ前に消す。どこまでできるかを出すだけで、最後に必ず落として記録を残す
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "../app/app";
import { article, button, heading, region, textbox } from "../app/screen";
import { dialog, list } from "../app/screen";

const mac = process.platform === "darwin";
const here = import.meta.dirname;
const dist = path.join(here, "../dist");
const tool = path.join(dist, mac ? "probe" : "probe.exe");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const composer = textbox("あなたとして リード に送信");

function run(file: string, ...args: string[]): string {
  const started = Date.now();
  const r = spawnSync(file, args, { encoding: "utf8", timeout: 60_000 });
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  const shown = args.map((a) => (a.length > 120 ? `${a.slice(0, 120)}…` : a)).join(" ");
  console.log(`$ ${path.basename(file)} ${shown} → ${r.status} (${Date.now() - started}ms)\n${text}`);
  return text;
}
const t = (...args: string[]) => run(tool, ...args);
const ps = (command: string) =>
  run("powershell", "-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`);

function pidOf(home: string): string {
  if (mac) return execFileSync("pgrep", ["-f", "tsumugi.app/Contents/MacOS/bun"], { encoding: "utf8" }).trim().split("\n")[0];
  return ps(
    `(Get-CimInstance Win32_Process -Filter "Name='bun.exe'" | Where-Object { $_.ExecutablePath -like '${home}*' -or $_.CommandLine -like '*${home}*' } | Select-Object -First 1).ProcessId`,
  ).trim();
}

test("試し", async ({ app }, info) => {
  const { screen, home } = app;
  mkdirSync(info.outputDir, { recursive: true });
  let n = 0;
  // macOS で済んだものは流さない
  const done = ["引用符", "貼り付け", "ファイルを選ぶ", "ドラッグ", "ショートカット", "メニュー"];
  const step = async (name: string, f: () => Promise<unknown>) => {
    if ((mac ? done : ["引用符", "貼り付け", "ファイルを選ぶ", "ショートカット", "窓のボタン", "置き場所", "ドラッグ"]).some((d) => name.includes(d))) return;
    console.log(`\n===== ${name}`);
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("60 秒で打ち切り")), 60_000); });
      await Promise.race([f(), late]);
    } catch (e) {
      console.log(`!! ${e instanceof Error ? e.message : String(e)}`);
    }
    clearTimeout(timer);
    const file = info.outputPath(`${String(++n).padStart(2, "0")}-${name.replace(/[^\p{L}\p{N}]+/gu, "_")}.png`);
    if (mac) spawnSync("screencapture", ["-x", file]);
    else spawnSync(tool, ["shot", file]);
    console.log(`(${Date.now() - started}ms)`);
  };
  const show = async (what: string) => {
    await sleep(700);
    console.log(`${what}: 欄=${JSON.stringify(await screen.read(composer))} 送信済み=${JSON.stringify(await screen.read(article("あなた")))}`);
  };
  const clear = () => screen.fill("", composer);
  const ax = (...args: string[]) => run(path.join(dist, "ax"), ...args);

  if (mac) execFileSync("swiftc", ["-swift-version", "5", "-O", path.join(here, "mac.swift"), "-o", tool]);
  else
    run(
      String.raw`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`,
      "/nologo", "/utf8output", "/codepage:65001", `/out:${tool}`, "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
      path.join(here, "win.cs"),
    );
  const pid = pidOf(home);
  console.log(`pid ${pid}`);
  const key = {
    enter: () => (mac ? t("key", "36") : t("keys", "0D")),
    paste: () => (mac ? t("key", "9", "c") : t("keys", "11+56")),
    selectAll: () => (mac ? t("key", "0", "c") : t("keys", "11+41")),
  };
  const front = async () => {
    if (mac) {
      t("front");
      t("activate", pid);
      await sleep(500);
      t("front");
    } else t("front", pid);
  };
  const focusComposer = async () => {
    await front();
    if (mac) {
      // 既にある ax には欄を押す命令が無いので、枠の真ん中を本物のポインタで押す
      const line = ax("dump", pid).split("\n").find((l) => l.includes("AXTextArea"));
      console.log(line);
    }
  };

  await step("最初の窓", async () => {
    if (mac) { t("rects", pid); await front(); t("rects", pid); }
    else { t("windows", pid); t("title", pid); await front(); }
  });

  if (!mac)
    await step("日本語の変換の用意", async () => {
      t("layouts");
      ps("Get-WinUserLanguageList | Format-List; Get-InstalledLanguage | Format-Table -AutoSize; Get-WindowsCapability -Online -Name '*ja-JP*' | Format-Table -AutoSize; Get-ChildItem C:\\Windows\\System32\\IME -ErrorAction SilentlyContinue | Select-Object Name; Get-ComputerInfo OsName,OsVersion");
      ps("$l = Get-WinUserLanguageList; $l.Add('ja-JP'); Set-WinUserLanguageList $l -Force; Get-WinUserLanguageList | Format-List");
      t("layouts");
    });
  await step("フォルダ選びのダイアログ", async () => {
    await screen.see(heading("はじめに"));
    const target = path.join(home, "repos");
    mkdirSync(path.join(home, "Desktop"), { recursive: true });
    await screen.press(button("置き場所を追加"));
    await sleep(3000);
    if (mac) {
      t("rects", pid); t("front");
      console.log(ax("dump", pid).slice(0, 6000));
      if (existsSync(path.join(dist, "ax"))) spawnSync("screencapture", ["-x", info.outputPath("dialog.png")]);
      t("key", "5", "cs"); await sleep(1500);
      t("clip", "text", target); t("key", "9", "c"); await sleep(1000);
      spawnSync("screencapture", ["-x", info.outputPath("dialog-goto.png")]);
      t("key", "36"); await sleep(1500);
      spawnSync("screencapture", ["-x", info.outputPath("dialog-after.png")]);
      t("key", "36"); await sleep(2000);
    } else {
      t("windows", pid);
      spawnSync(tool, ["shot", info.outputPath("dialog.png")]);
      t("dialog", pid, target); await sleep(2000); t("windows", pid);
    }
    console.log(`一覧: ${JSON.stringify(await screen.read({ role: "list", name: "リポジトリの置き場所" }))}`);
  });

  await step("タスクを作る", async () => {
    const candidate = button(`候補: ${path.join(home, "repos")}`);
    if ((await screen.read(candidate)).length > 0) await screen.press(candidate);
    await screen.fill(path.join(home, "workspaces"), textbox("ワークスペースの置き場所"));
    await screen.press(button("開始"));
    await screen.press(button("ワークスペースを作成"));
    const w = dialog("新しいワークスペース");
    await screen.fill("work", w, textbox("名前"));
    await screen.press(w, button("作成"));
    await screen.press(button("新しいタスク"));
    const d = dialog("新しいタスク");
    await screen.fill("greet", d, textbox("タスク名"));
    await screen.fill("app", d, textbox("リポジトリ"));
    await screen.press(d, list("検索結果"), button());
    await sleep(1000);
    await screen.press(d, button("作成"));
    await screen.see(heading("greet"));
    await screen.see(composer);
  });
  await step("作れていなければ、候補なしで続ける", async () => {
    if ((await screen.read(composer)).length > 0) return;
    console.log(JSON.stringify(await screen.read(button())));
  });

  await step("貼り付け 引用符", async () => {
    await focusComposer();
    t("clip", "text", `a "b" 'c' -- d... "e"`);
    await key.paste(); await show("貼ったあと");
    await key.enter(); await show("送ったあと");
  });
  await step("キーで打つ 引用符", async () => {
    await focusComposer();
    if (mac) t("type", `a "b" 'c' -- d... "e" f`);
    else t("keys", "41", "20", "10+DE", "42", "10+DE", "20", "DE", "43", "DE", "20", "BD", "BD", "20", "44", "BE", "BE", "BE");
    await show("打ったあと");
    await key.enter(); await show("送ったあと");
    if (mac) { t("unicode", `a "b" 'c' -- "e"`); await show("文字で打ったあと"); await clear(); }
  });
  if (mac)
    await step("アクセシビリティで入れる 引用符", async () => {
      for (let i = 0; i < 5; i++) { await screen.fill(`{"a":"b","c":"d"} ${i}`, composer); await show("入れたあと"); }
      await clear();
      run("defaults", "read", "-g"); run("defaults", "read", "dev.kukv.tsumugi");
    });

  const file = path.join(home, "メモ 1.txt");
  writeFileSync(file, "添付の中身");
  const png = path.join(home, "a.png");
  writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const shown = async () => { await sleep(1500); console.log(`ボタン: ${JSON.stringify((await screen.read(region("会話"), button())).slice(-25))} 全部: ${JSON.stringify(await screen.read(region("会話"))).slice(-600)}`); if (mac) console.log(ax("dump", pid).split("\n").filter((l) => /メモ|png|外す|添付/.test(l)).join("\n")); };
  await step("ファイルの貼り付け", async () => { await focusComposer(); t("clip", "file", file); await key.paste(); await shown(); });
  await step("画像の貼り付け", async () => { await focusComposer(); t("clip", "png", png); await key.paste(); await shown(); });
  await step("ファイルを選ぶ", async () => {
    await screen.press(button("ファイルを添付"));
    await sleep(2500);
    if (mac) {
      t("rects", pid);
      spawnSync("screencapture", ["-x", info.outputPath("picker.png")]);
      t("key", "5", "cs"); await sleep(1500); t("clip", "text", file); t("key", "9", "c"); await sleep(1000); t("key", "36"); await sleep(1500); t("key", "36");
    } else {
      // ダイアログは WebView2 のプロセスが持つかもしれない
      t("windows", pid);
      for (const id of ps("(Get-Process msedgewebview2 -ErrorAction SilentlyContinue).Id").split(/\s+/)) if (/^\d+$/.test(id)) { const w = t("windows", id); if (w.includes("#32770")) t("dialog", id, file); }
      if (spawnSync(tool, ["windows", pid], { encoding: "utf8" }).stdout.includes("#32770")) t("dialog", pid, file);
    }
    await shown();
  });
  await step("ドラッグ", async () => {
    await front();
    if (!mac) { t("maximize", pid); await sleep(1000); }
    // 窓の下のほうの真ん中(入力欄のあたり)へ落とす
    const r = mac ? /window .*?\(([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\)/.exec(t("rects", pid)) : null;
    const w = mac ? null : /「tsumugi」 id=\d+ \((-?\d+),(-?\d+)\)-\((-?\d+),(-?\d+)\) iconic/.exec(t("windows", pid));
    const box = r ? { x: +r[1], y: +r[2], r: +r[1] + +r[3], b: +r[2] + +r[4] } : w ? { x: +w[1], y: +w[2], r: +w[3], b: +w[4] } : undefined;
    if (!box) throw new Error("窓の枠が分からない");
    for (const up of [90, 110]) { t("drag", file, String(Math.round(box.x + (box.r - box.x) * 0.6)), String(Math.round(box.b - up))); await shown(); }
  });

  await step("ショートカット", async () => {
    await front();
    console.log(`前: ${(await screen.read({ role: "navigation" })).length}`);
    if (mac) t("key", "1", "cs"); else t("keys", "11+10+53");
    await sleep(1000);
    console.log(`閉じたあと: ${(await screen.read({ role: "navigation" })).length}`);
    if (mac) t("key", "1", "cs"); else t("keys", "11+10+53");
    await sleep(1000);
    console.log(`開いたあと: ${(await screen.read({ role: "navigation" })).length}`);
  });

  if (mac) {
    await step("メニュー", async () => {
      await screen.fill("メニューの確かめ", composer);
      await focusComposer();
      for (const item of ["すべてを選択", "カット", "ペースト", "取り消す", "やり直す", "すべてを選択", "コピー"]) {
        ax("press", pid, "menuitem", item); await show(item); t("paste?");
      }
      ax("press", pid, "menuitem", "tsumugi を隠す"); await sleep(1500); t("front"); t("rects", pid);
      run("osascript", "-e", 'tell application "System Events" to get visible of (first process whose unix id is ' + pid + ")");
      t("activate", pid); await sleep(1000); t("front");
    });
    t("select", "com.apple.inputmethod.Kotoeri.RomajiTyping", "com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese");
    const finder = () => execFileSync("pgrep", ["-x", "Finder"], { encoding: "utf8" }).trim().split("\n")[0];
    await clear(); await front(); t("activate", finder()); await sleep(1000); t("activate", pid); await sleep(1000);
    const shot = (n: string) => spawnSync("screencapture", ["-x", info.outputPath(`${n}.png`)]);
    await step("変換 候補なし", async () => {
      t("type", "kanji"); await show("打った"); await key.enter(); await show("Enter 1"); shot("A1");
      t("type", "desu"); await show("続けて打った"); await key.enter(); await show("Enter 2"); shot("A2"); await key.enter(); await show("Enter 3"); shot("A3");
    });
    await step("変換 候補あり", async () => {
      t("type", "kanji"); await show("打った"); t("key", "49"); await show("変換した");
      for (let i = 1; i <= 4; i++) { await key.enter(); await show(`Enter ${i}`); shot(`B${i}`); }
    });
    t("select", "com.apple.keylayout.US");
  } else {
    await step("窓のボタン", async () => {
      t("title", pid); t("maximize", pid); await sleep(1000); t("title", pid);
      t("titleclick", pid, "3"); await sleep(1000); t("windows", pid);
      t("maximize", pid); await sleep(700);
      t("titleclick", pid, "2"); await sleep(1000); t("windows", pid); t("restore", pid); await sleep(700);
    });
    await step("変換 続けて打つ", async () => {
      await clear(); await front(); t("maximize", pid); await sleep(700); t("click", "700", "610"); await sleep(300);
      t("langall", pid, "00000411"); t("keys", "4B", "41", "4E", "4A", "49"); await show("切り替える前");
      t("keys", "1B", "1B"); await clear(); t("click", "700", "610"); await sleep(300); t("keys", "F3");
      t("keys", "4B", "41", "4E", "4A", "49"); await show("打った"); t("keys", "20"); await show("変換した"); await key.enter(); await show("Enter 1");
      t("keys", "44", "45", "53", "55"); await show("続けて打った"); await key.enter(); await show("Enter 2"); await key.enter(); await show("Enter 3");
    });
    await step("置き場所", async () => {
      const list = (d: string) => console.log(d, existsSync(d) ? readdirSync(d) : "無い");
      list(path.join(home, "Roaming", "dev.kukv.tsumugi")); list(path.join(home, "Local", "dev.kukv.tsumugi")); list(path.join(home, "Local", "dev.kukv.tsumugi", "logs"));
      list(path.join(homedir(), "AppData", "Roaming", "dev.kukv.tsumugi")); list(path.join(homedir(), "AppData", "Local", "dev.kukv.tsumugi"));
    });
  }

  throw new Error("試しの終わり。記録を残すため、わざと落とす");
});
