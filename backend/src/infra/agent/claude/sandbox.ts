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
// env はキャッシュの置き場を変える環境変数を読む。sockets は SSH のエージェントのソケットのパス。
// secrets は読ませない場所(リモート接続の鍵の置き場所)。hidden は、それが別の道から見えるので Bash にだけ見せない場所(mounts.ts)。
// commondirs は、Linux で書き込みを塞ぐ commondir(commondir.ts が先に置いたもの)。linux はキャッシュの既定の置き場を Linux のものにするか。
export type SandboxEnv = {
  readonly home: string;
  readonly env: Readonly<Record<string, string>>;
  readonly sockets: readonly string[];
  readonly secrets: readonly string[];
  readonly hidden?: readonly string[];
  readonly commondirs?: readonly string[];
  readonly linux: boolean;
};

// FlagSandbox は動いている claude に送り直すときの sandbox(applyFlagSettings の引数)。
// 起動のときの SandboxSettings とは network.allow の domain の形だけが違う(ここでは allow を使わない)。
export type FlagSandbox = NonNullable<Parameters<Query["applyFlagSettings"]>[0]["sandbox"]>;

// sandboxSettings は scope にどの役割にも共通の部分(固定の値、通信を許す先、キャッシュ、ソケット)を足した指定。
// 書けるのはキャッシュと scope.allowWrite。ソケットは SSH のエージェントのものだけを許す(allowAllUnixSockets は使わない)。
// enableWeakerNetworkIsolation は gh が証明書を確かめるのに要る。
export function sandboxSettings(scope: sandbox.Scope, e: SandboxEnv): SandboxSettings & FlagSandbox {
  // Linux では、無いファイルを塞ぐと空の身代わりが置かれ、そのあいだ本体の git が全部失敗する。先に置いたものだけを塞ぐ
  // (起動のあとに増えたリポの分は入らないが、増えるのはリードだけで、リードは共通の置き場の根を書けない)
  // rebase-merge は、本体で利用者が rebase を続けるときの手順の置き場で、命令(exec)を足せる。
  // Linux では塞がない。身代わりが置かれると、本体が rebase の途中に見えて、新しい rebase が失敗する
  const commondirs = e.linux
    ? (e.commondirs ?? [])
    : (scope.commonDirs ?? []).flatMap((p) => [p.join("commondir").toString(), p.join("rebase-merge").toString()]);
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
      denyWrite: [...scope.denyWrite.map((p) => p.toString()), ...commondirs, ...e.secrets],
      denyRead: [...e.secrets, ...(e.hidden ?? [])],
    },
  };
}

// caches は道具のキャッシュの置き場(Mac か Linux の既定)。環境変数で変えていればそちらを使う。
// mise の道具を入れる場所は開けない(入れた道具を書き換えられないように)。
export function caches(e: SandboxEnv): string[] {
  const home = (...p: string[]) => path.join(e.home, ...p);
  const or = (name: string, def: string) => {
    const v = e.env[name] ?? "";
    return v === "" ? def : v;
  };
  const xdg = (name: string, def: string) => {
    const v = e.env[name] ?? "";
    // 仕様で、絶対パスでない値は無視する
    return v.startsWith("/") ? v : def;
  };
  const cache = e.linux ? xdg("XDG_CACHE_HOME", home(".cache")) : home("Library", "Caches");
  const pnpm = e.linux ? path.join(xdg("XDG_DATA_HOME", home(".local", "share")), "pnpm") : home("Library", "pnpm");
  // npm は小文字と大文字のどちらも読み、両方あれば小文字を使う。
  return [
    or("npm_config_cache", or("NPM_CONFIG_CACHE", home(".npm"))),
    or("BUN_INSTALL_CACHE_DIR", home(".bun", "install", "cache")),
    path.join(pnpm, "store"),
    path.join(cache, "pnpm"),
    path.join(cache, e.linux ? "yarn" : "Yarn"),
    home(".yarn", "berry"),
    or("MISE_CACHE_DIR", path.join(cache, "mise")),
  ];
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
