import type { Query, SandboxSettings } from "@anthropic-ai/claude-agent-sdk";
// Claude Code のサンドボックスの指定(SDK の sandbox)。役割ごとの範囲に、どの役割にも共通の部分を足す。
import path from "node:path";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import { equalFold, isSpace, trimSpace } from "../../../domain/strings";

// 通信を許す先。git と gh(GitHub)、npm と yarn の取得先、mise の版の一覧。
const allowedDomains = [
  "github.com",
  "api.github.com",
  "*.githubusercontent.com",
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "repo.yarnpkg.com",
  "mise-versions.jdx.dev",
];

// SandboxEnv はサンドボックスの指定を組むのに要る、このマシンの値。
// toolCache は道具の専用のキャッシュの置き場(toolcache.ts)。利用者のキャッシュは、サンドボックスの外でも使うので開けない。
// sockets は SSH のエージェントのソケットのパス。secrets は読ませない場所(リモート接続の鍵の置き場所)。linux は Linux で動いているか。
export type SandboxEnv = {
  readonly toolCache: string;
  readonly sockets: readonly string[];
  readonly secrets: readonly string[];
  readonly linux: boolean;
};

// FlagSandbox は動いている claude に送り直すときの sandbox(applyFlagSettings の引数)。
// 起動のときの SandboxSettings とは network.allow の domain の形だけが違う(ここでは allow を使わない)。
export type FlagSandbox = NonNullable<Parameters<Query["applyFlagSettings"]>[0]["sandbox"]>;

// sandboxSettings は scope にどの役割にも共通の部分(固定の値、通信を許す先、キャッシュ、ソケット)を足した指定。
// 書けるのは toolCache と scope.allowWrite。ソケットは SSH のエージェントのものだけを許す(allowAllUnixSockets は使わない)。
// enableWeakerNetworkIsolation は gh が証明書を確かめるのに要る。
export function sandboxSettings(given: sandbox.Scope, e: SandboxEnv): SandboxSettings & FlagSandbox {
  // Linux では、無いファイルを塞ぐと空の身代わりが置かれ、そのあいだ本体の git が全部失敗する
  const commondirs = e.linux ? [] : (given.commonDirs ?? []).map((p) => p.join("commondir"));
  const scope = { ...given, denyWrite: [...given.denyWrite, ...commondirs] };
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
      allowWrite: [e.toolCache, ...scope.allowWrite.map((p) => p.toString())],
      denyWrite: [...scope.denyWrite.map((p) => p.toString()), ...e.secrets],
      denyRead: [...e.secrets],
    },
  };
}

// identityAgents は `ssh -G <host>` の出力 sshG から identityagent のソケットのパスを取り出す。
// ~ は home にする。none(使わない)と SSH_AUTH_SOCK(環境変数のものを使う)は捨てる。引用符は外す。
export function identityAgents(sshG: string, home: string): string[] {
  const out: string[] = [];
  for (const raw of sshG.split("\n")) {
    const line = trimSpace(raw);
    const key = "identityagent";
    if (!equalFold(line.slice(0, key.length), key) || !isSpace(line.charAt(key.length))) continue;
    let v = trimSpace(line.slice(key.length));
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    if (v === "" || v === "none" || v === "SSH_AUTH_SOCK") continue;
    if (v === "~") v = home;
    else if (v.startsWith("~/")) v = path.join(home, v.slice(2));
    out.push(v);
  }
  return out;
}
