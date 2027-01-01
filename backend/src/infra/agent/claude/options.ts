// StartOptions から Agent SDK の Options を組み立てる。
import type { Options, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import type { StartOptions } from "../../../app/session/cli";
import { mergeEnv } from "../../proc/proc";
import type { SandboxEnv } from "../sandbox";
import { sandboxSettings } from "./sandbox";

// SdkParts は起動の側(アダプター)が差し込む部品。sdkOptions は sandboxEnv のほかを受け取ってそのまま入れる。
// sandboxEnv はサンドボックスの指定を組むのに使う(範囲が無ければ使わない)。
// canUseTool は必ず渡す(許可確認を画面で受けるため。渡すと SDK が --permission-prompt-tool stdio を付ける)。
// pathToClaudeCodeExecutable も必ず渡す(省くと SDK は同梱の claude を探し、無ければ起動の前に投げる)。
export type SdkParts = Required<Pick<Options, "pathToClaudeCodeExecutable" | "canUseTool">> &
  Pick<Options, "spawnClaudeCodeProcess" | "hooks" | "mcpServers" | "abortController" | "stderr"> & {
    readonly sandboxEnv: SandboxEnv;
  };

// sdkOptions はエージェントを起動するときの Options。
// 役割の指示は Claude Code の既定のプロンプトに足す。systemPrompt を省くと既定のプロンプトが空になる。
// snapshot は false にし、再開のたびに今の指示を使わせる。
// settingSources は渡さない(claude -p と同じく、利用者の普段の設定を全部読む)。
// 許可モードと道具の縛りは StartOptions に値があるときだけ渡す(空なら利用者の普段の設定に従う)。
// env は SDK が環境変数の全部を置き換えるので、このプロセスの環境変数に足して渡す。
// Windows では名前の大文字と小文字を区別せずに上書きする。
// SDK から起動した claude は、CLAUDE_CODE_ARTIFACT=1 が無いと Artifact の道具を出さない。利用者が設定で切っていれば、渡しても出ない。
// サンドボックスは範囲があるときだけ掛ける。設定(sandbox を含む)はコマンドラインに載せず、stdin の initialize で渡す(2.1.327 以降が要る。minVersion)。
export function sdkOptions(opts: StartOptions, parts: SdkParts): Options {
  const { sandboxEnv, ...rest } = parts;
  const o: Options = {
    ...rest,
    cwd: opts.cwd.toString(),
    systemPrompt: { type: "preset", preset: "claude_code", append: opts.systemPrompt, snapshot: false },
    plugins: pluginsOf(opts),
    env: mergeEnv({ CLAUDE_CODE_ARTIFACT: "1", ...envOf(opts.env) }),
    settingsDelivery: "initialize",
  };
  if (opts.configRoot !== undefined) o.projectConfigRoot = opts.configRoot.toString();
  if (opts.sandbox !== undefined) o.sandbox = sandboxSettings(opts.sandbox, sandboxEnv);
  if (opts.resume !== undefined) {
    o.resume = opts.resume.toString();
    // 同じセッションのまま途中から続ける。forkSession は残した戻り先を使えなくするおそれがあり、
    // resumeDropsTurn は作業中に送った発言があると断られるので、付けない
    if (opts.resumeAt !== "") o.resumeSessionAt = opts.resumeAt;
  }
  const { choice } = opts;
  if (choice.model !== undefined) o.model = choice.model.toString();
  if (choice.effort !== "") o.effort = choice.effort;
  // 値は確かめずに渡す(知らない値は claude が断る)
  if (opts.permissionMode !== "") o.permissionMode = opts.permissionMode as PermissionMode;
  const allowed = [...opts.allowedTools, ...opts.readable.map((d) => readRule(d.toString()))];
  if (allowed.length > 0) o.allowedTools = allowed;
  const disallowed = [...opts.disallowedTools, ...opts.hidden.flatMap((d) => denyRules(d.toString()))];
  if (disallowed.length > 0) o.disallowedTools = disallowed;
  return o;
}

// under は許可と拒否の決まりに書く「dir の下の全部」。絶対パスは // で始め、Windows の C:\a は //c/a と書く。
function under(dir: string): string {
  const posix = dir.replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`).replaceAll("\\", "/");
  return `/${posix}/**`;
}

// readRule は dir の下のファイルを確認なしで読ませる許可の決まり。
export function readRule(dir: string): string {
  return `Read(${under(dir)})`;
}

// denyRules は dir の下を読ませず、書き換えさせない拒否の決まり(Edit は書き換える道具の全部に効く)。
export function denyRules(dir: string): string[] {
  return [`Read(${under(dir)})`, `Edit(${under(dir)})`];
}

// pluginsOf は同梱のプラグインを読ませる指定。
// プラグインの .mcp.json は読ませない(道具はアプリの中の MCP サーバー。前の版(Go 版)の置き場所に残った .mcp.json が
// 古い tsumugi mcp を起動しないように)。
export function pluginsOf(opts: StartOptions): NonNullable<Options["plugins"]> {
  return [{ type: "local", path: opts.pluginDir.toString(), skipMcpDiscovery: true }];
}

// "K=V" の並びを名前と値の組にする。値は最初の = より後ろ。= の無い項目は捨てる。同じ名前は後のものを使う。
export function envOf(env: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of env) {
    const i = kv.indexOf("=");
    if (i <= 0) continue;
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}
