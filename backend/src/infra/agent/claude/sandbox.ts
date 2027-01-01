import type { Query, SandboxSettings } from "@anthropic-ai/claude-agent-sdk";
// Claude Code のサンドボックスの指定(SDK の sandbox)。役割ごとの範囲に、どの役割にも共通の部分を足す。
import type * as sandbox from "../../../domain/sandbox/sandbox";
import { allowedDomains, caches, type SandboxEnv } from "../sandbox";

// FlagSandbox は動いている claude に送り直すときの sandbox(applyFlagSettings の引数)。
// 起動のときの SandboxSettings とは network.allow の domain の形だけが違う(ここでは allow を使わない)。
export type FlagSandbox = NonNullable<Parameters<Query["applyFlagSettings"]>[0]["sandbox"]>;

// sandboxSettings は scope にどの役割にも共通の部分(固定の値、通信を許す先、キャッシュ、ソケット)を足した指定。
// 書けるのはキャッシュと scope.allowWrite。scope.denyRead は読ませない(allowRead は渡さない)。ソケットは SSH のエージェントのものだけを許す(allowAllUnixSockets は使わない)。
// enableWeakerNetworkIsolation は gh が証明書を確かめるのに要る。
export function sandboxSettings(scope: sandbox.Scope, e: SandboxEnv): SandboxSettings & FlagSandbox {
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    enableWeakerNetworkIsolation: true,
    network: {
      allowedDomains: [...allowedDomains],
      ...(e.sockets.length > 0 ? { allowUnixSockets: [...e.sockets] } : {}),
    },
    filesystem: {
      allowWrite: [...caches(e), ...scope.allowWrite.map((p) => p.toString())],
      denyWrite: scope.denyWrite.map((p) => p.toString()),
      denyRead: scope.denyRead.map((p) => p.toString()),
    },
  };
}
