// StartOptions から Agent SDK の Options を組み立てる(Go の internal/infra/claude/protocol.go の Args に当たる)。
import type { Options, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import type { StartOptions } from "../../../app/session/cli";
import { mergeEnv } from "../../proc/proc";

// SdkParts は起動の側(アダプター)が差し込む部品。sdkOptions は受け取ってそのまま入れる。
// canUseTool は必ず渡す(Go が --permission-prompt-tool stdio を必ず付けていたのと同じ。渡すと SDK が付ける)。
// pathToClaudeCodeExecutable も必ず渡す(省くと SDK は同梱の claude を探し、無ければ起動の前に投げる)。
export type SdkParts = Required<Pick<Options, "pathToClaudeCodeExecutable" | "canUseTool">> &
  Pick<Options, "spawnClaudeCodeProcess" | "hooks" | "mcpServers" | "abortController" | "stderr">;

// sdkOptions はエージェントを起動するときの Options。
// 役割の指示は Claude Code の既定のプロンプトに足す(Go の --append-system-prompt)。systemPrompt を省くと既定のプロンプトが空になる。
// snapshot は false にし、再開のたびに今の指示を使わせる(Go が再開のたびに --append-system-prompt を渡していたのと同じ)。
// settingSources は渡さない(claude -p と同じく、利用者の普段の設定を全部読む)。
// 許可モードと道具の縛りは StartOptions に値があるときだけ渡す(空なら利用者の普段の設定に従う)。
// env は SDK が環境変数の全部を置き換えるので、このプロセスの環境変数に足して渡す(Go の os.Environ() に足すのと同じ。
// Windows では名前の大文字と小文字を区別せずに上書きする)。
export function sdkOptions(opts: StartOptions, parts: SdkParts): Options {
  const o: Options = {
    ...parts,
    cwd: opts.cwd.toString(),
    systemPrompt: { type: "preset", preset: "claude_code", append: opts.systemPrompt, snapshot: false },
    plugins: pluginsOf(opts),
    env: mergeEnv(envOf(opts.env)),
  };
  if (!opts.resume.isZero()) o.resume = opts.resume.toString();
  if (opts.model !== "") o.model = opts.model;
  // 値は Go と同じく確かめずに渡す(知らない値は claude が断る)
  if (opts.permissionMode !== "") o.permissionMode = opts.permissionMode as PermissionMode;
  if (opts.allowedTools.length > 0) o.allowedTools = [...opts.allowedTools];
  if (opts.disallowedTools.length > 0) o.disallowedTools = [...opts.disallowedTools];
  return o;
}

// pluginsOf は同梱のプラグインを読ませる指定。
// プラグインの .mcp.json は読ませない(道具はアプリの中の MCP サーバー。Go 版の置き場所に残った .mcp.json が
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
