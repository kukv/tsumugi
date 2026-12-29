// wsl-check を CI で確かめるための、偽の claude。頼まれた文の「`…` をそのまま実行して」のコマンドを動かし、結果を返す。
// FAKE_SANDBOX=1 なら、渡されたサンドボックスの指定のうち、書ける場所と読ませない場所を bubblewrap で掛けて動かす。
// 本物の claude の掛け方とは違うので、守りの強さの確かめにはならない(台本が縛られた中でも最後まで流れることを見る)。
// FAKE_LOGGED_OUT=1 なら、ログインしていないと答える。
import { existsSync } from "node:fs";
import { testedVersion } from "../src/infra/agent/claude/version";

type Filesystem = { allowWrite?: string[]; denyRead?: string[]; denyWrite?: string[] };
type Line = {
  type: string;
  request_id?: string;
  request?: { subtype: string; settings?: { sandbox?: { filesystem?: Filesystem } } };
  message?: { content: string | { text?: string }[] };
};

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log(`${testedVersion} (Claude Code)`);
  process.exit(0);
}
if (args[0] === "auth") process.exit(process.env["FAKE_LOGGED_OUT"] === "1" ? 1 : 0);

const session_id = crypto.randomUUID();
let filesystem: Filesystem = {};

function write(line: object): void {
  process.stdout.write(`${JSON.stringify({ session_id, uuid: crypto.randomUUID(), ...line })}\n`);
}

function command(cmd: string): string[] {
  const shell = ["sh", "-c", cmd];
  if (process.env["FAKE_SANDBOX"] !== "1") return shell;
  const { allowWrite = [], denyRead = [], denyWrite = [] } = filesystem;
  const there = (paths: string[]) => paths.filter((p) => existsSync(p) && !denyRead.includes(p));
  const cwd = process.cwd();
  return [
    "bwrap",
    ..."--ro-bind / / --dev /dev --proc /proc --unshare-pid --unshare-net --die-with-parent".split(" "),
    "--bind",
    cwd,
    cwd,
    ...there(allowWrite).flatMap((p) => ["--bind", p, p]),
    // エージェントの git の置き場は、本物では Claude Code が開ける
    ...gitDirs(cwd).flatMap((p) => ["--bind", p, p]),
    ...there(denyWrite).flatMap((p) => ["--ro-bind", p, p]),
    ...denyRead.flatMap((p) => ["--tmpfs", p, "--remount-ro", p]),
    ...shell,
  ];
}

function gitDirs(cwd: string): string[] {
  const r = Bun.spawnSync(["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r.exitCode === 0 ? [r.stdout.toString().trim()] : [];
}

async function onUser(text: string): Promise<void> {
  write({ type: "system", subtype: "init" });
  const cmd = /`(.*?)` をそのまま実行して/.exec(text)?.[1];
  let said = "動かすものがありません";
  if (cmd !== undefined) {
    const p = Bun.spawn(command(cmd), { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    said = `終了コード ${code} ${out} ${err}`;
  }
  const content = [{ type: "text", text: said }];
  write({
    type: "assistant",
    parent_tool_use_id: null,
    message: { id: crypto.randomUUID(), type: "message", role: "assistant", content },
  });
  write({ type: "result", subtype: "success", is_error: false, result: "" });
}

for await (const raw of console) {
  if (raw === "") continue;
  const line = JSON.parse(raw) as Line;
  if (line.type === "control_request") {
    const { subtype, settings } = line.request ?? {};
    const init = subtype === "initialize";
    if (init) filesystem = settings?.sandbox?.filesystem ?? {};
    const response = init ? { commands: [], models: [], hook_on_failure_supported: true, settings_applied: true } : {};
    write({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response } });
  } else if (line.type === "user") {
    const content = line.message?.content ?? "";
    await onUser(typeof content === "string" ? content : content.map((c) => c.text ?? "").join(""));
  }
}
