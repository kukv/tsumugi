// 一時的なもの。プロセスの親子を調べる PowerShell の書き方ごとの時間を測る。
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const cim = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }';
const net =
  "foreach ($p in ([wmisearcher]'SELECT ProcessId, ParentProcessId FROM Win32_Process').Get()) { \"$($p['ProcessId']) $($p['ParentProcessId'])\" }";
const keep = /^(path|systemroot|systemdrive|windir|comspec|pathext|programfiles|programdata)$/i;
const all = process.env as Record<string, string>;
const bare = () => {
  const home = mkdtempSync(path.join(tmpdir(), "pt-"));
  return {
    ...Object.fromEntries(Object.entries(all).filter(([k]) => keep.test(k))),
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    TEMP: home,
    TMP: home,
  };
};
for (const [name, script, env] of [
  [".NET 一時ホーム", net, bare()],
  ["CIM 一時ホーム", cim, bare()],
  [".NET 一時ホーム 2", net, bare()],
  ["CIM ふだん", cim, all],
  [".NET ふだん", net, all],
  ["何もしない 一時ホーム", "1", bare()],
] as const) {
  const at = Date.now();
  const p = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  const out = await new Response(p.stdout).text();
  const err = await new Response(p.stderr).text();
  await p.exited;
  console.log(
    `${name}: ${Date.now() - at}ms, code ${p.exitCode}, 行 ${out.split("\n").length}, 自分 ${new RegExp(`^${process.pid} \\d+`, "m").test(out)} ${err.slice(0, 200)}`,
  );
}
