// CLI に依存しない、サンドボックスの共通の値(通信を許す先、道具のキャッシュ、SSH のエージェントのソケット)。
import { homedir } from "node:os";
import path from "node:path";
import { errorText } from "../../domain/errors";
import { equalFold, isSpace, trimSpace } from "../../domain/strings";
import { exitStatus, run, withTimeout } from "../proc/proc";

// ssh -G で SSH のエージェントのソケットを調べるときの上限。
const sshTimeout = 5000;

// 通信を許す先。git と gh(GitHub)、npm と yarn の取得先、mise の版の一覧。
export const allowedDomains: readonly string[] = [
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
export type SandboxEnv = {
  readonly home: string;
  readonly env: Readonly<Record<string, string>>;
  readonly sockets: readonly string[];
};

// caches は道具のキャッシュの置き場(Mac の既定)。環境変数で変えていればそちらを使う。
// mise の道具を入れる場所は開けない(入れた道具を書き換えられないように)。
export function caches(e: SandboxEnv): string[] {
  const home = (...p: string[]) => path.join(e.home, ...p);
  const or = (name: string, def: string) => {
    const v = e.env[name] ?? "";
    return v === "" ? def : v;
  };
  // npm は小文字と大文字のどちらも読み、両方あれば小文字を使う。
  return [
    or("npm_config_cache", or("NPM_CONFIG_CACHE", home(".npm"))),
    or("BUN_INSTALL_CACHE_DIR", home(".bun", "install", "cache")),
    home("Library", "pnpm", "store"),
    home("Library", "Caches", "pnpm"),
    home("Library", "Caches", "Yarn"),
    home(".yarn", "berry"),
    or("MISE_CACHE_DIR", home("Library", "Caches", "mise")),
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

// agentSockets はサンドボックスで許す SSH のエージェントのソケット。環境変数 SSH_AUTH_SOCK のものと、
// `ssh -G github.com` の identityagent(~/.ssh/config の IdentityAgent で指したもの)を、重ねずに並べる。
// ssh が無い・0 でない終了コード・上限(5 秒)を過ぎたときは、投げずに SSH_AUTH_SOCK のものだけにする(理由はログに残す)。
export async function agentSockets(ssh: string): Promise<string[]> {
  const auth = process.env["SSH_AUTH_SOCK"] ?? "";
  const out = auth === "" ? [] : [auth];
  try {
    const res = await run(ssh, ["-G", "github.com"], { signal: withTimeout(undefined, sshTimeout) });
    if (res.code !== 0) throw new Error(`${ssh} -G github.com: ${exitStatus(res.code)}`);
    for (const p of identityAgents(res.stdout, homedir())) if (!out.includes(p)) out.push(p);
  } catch (e) {
    console.warn("SSH のエージェントのソケットを調べられませんでした。SSH_AUTH_SOCK のものだけを許します", {
      err: errorText(e),
    });
  }
  return out;
}
