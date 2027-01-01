// Codex のサンドボックスの指定(権限プロファイル)。役割ごとの範囲に、利用者のプロファイルを土台として足す。
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { ConflictError, errorText, quote } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import { styleOf, touchesSecret } from "../../../domain/guard/guard";
import * as sandbox from "../../../domain/sandbox/sandbox";
import { toLower } from "../../../domain/strings";
import { spawnGroup, withTimeout } from "../../proc/proc";
import { canonicalPath } from "../guard";
import { allowedDomains, caches, type SandboxEnv } from "../sandbox";
import { type Toml, toml } from "./toml";

// codex に渡すプロファイルの名前。
export const profileName = "tsumugi";

// 利用者が default_permissions を決めていないか、組み込みのものを選んでいるときの土台。
// :danger-full-access は土台にできず、:read-only も書ける場所をこちらで足すので、どれも同じにする。
const defaultBase = ":workspace";

// サンドボックスの外での実行の頼みと、rules や権限の追加の確認は、利用者に出さずに断る。
// 許可すると、git の hooks など塞いだ所にも書けるようになるため。利用者の approval_policy に勝つ。
const approvalPolicy: Toml = {
  granular: {
    sandbox_approval: false,
    rules: false,
    request_permissions: false,
    skill_approval: true,
    mcp_elicitations: true,
  },
};

// 設定を読むだけに起こした codex の返事を待つ上限。
const configTimeout = 20_000;

type Access = "read" | "write" | "deny";
type Table = Readonly<Record<string, unknown>>;

// 役割ごとの、プロファイルを組むのに要る値。
export type ProfileOptions = {
  readonly scope: sandbox.Scope;
  // 書ける worktree。エージェントは担当の 1 つ、リードは自分のもの。
  readonly worktrees: readonly fspath.Abs[];
  // 作業場所。リードはタスクのフォルダで、直下は読むだけにする(あとからできるエージェントの worktree に、動いているリードが書けないように)。
  readonly cwd: fspath.Abs;
  // 読ませず、書かせないアプリのフォルダ(フックの問い合わせの口)。
  readonly hidden: fspath.Abs;
  readonly env: SandboxEnv;
};

const isTable = (v: unknown): v is Table => typeof v === "object" && v !== null && !Array.isArray(v);

const cannotStart = (why: string, e?: unknown) =>
  new ConflictError(`Codex のサンドボックスを用意できないため、起動できません。${why}`, { cause: e });

// agentGitDirs はエージェントの git の置き場。worktree の .git はエージェントが書き換えうるので読まず、
// アプリが git に聞いて組んだ範囲の塞ぐ所(置き場の gitdir と HEAD)から求める。
export function agentGitDirs(scope: sandbox.Scope): sandbox.GitDirs {
  const parent = (name: string) => scope.denyWrite.filter((p) => p.base() === name).map((p) => p.dir());
  const [gitDir, ...moreGit] = parent("gitdir");
  const [commonDir, ...moreCommon] = parent("HEAD");
  if (gitDir === undefined || commonDir === undefined || moreGit.length > 0 || moreCommon.length > 0) {
    throw new Error("エージェントの git の置き場が範囲から分かりません");
  }
  return { gitDir, commonDir };
}

// profileArgs は codex に渡す引数。config は利用者の設定(config/read の config)。
// 利用者のプロファイルを extends で土台にし、秘密のファイルの禁止を残す。同じ場所を利用者が deny にしていれば弱めない。
// 利用者の設定が、守る鍵の置き場所の中を開けていれば投げる(深い指定が勝つので、こちらの deny では塞げない)。
export async function profileArgs(o: ProfileOptions, config: Table): Promise<string[]> {
  const { name, merged } = userBase(config);
  const userFiles = table(merged["filesystem"]);
  await refuseOpenSecrets(merged, o);

  const files: Record<string, Toml> = {};
  const put = (p: string, access: Access) => {
    files[p] = override(userFiles[p], access);
  };
  for (const p of [":tmpdir", ":slash_tmp"]) put(p, "write");
  const open = [...o.worktrees, ...o.scope.allowWrite].map((p) => p.toString());
  // 絶対パスでない置き場は、codex が設定ごと断る
  for (const p of [...caches(o.env).filter((c) => fspath.isAbs(c)), ...open]) put(p, "write");
  if (!o.worktrees.some((w) => w.equals(o.cwd))) {
    // 絶対パスで read にしても、同じ場所の write(:workspace が開ける作業場所)に負けるので、元の指定を上書きする
    for (const key of [":workspace_roots", ":project_roots"]) {
      const user = userFiles[key];
      if (key === ":project_roots" && user === undefined) continue;
      files[key] = user === "deny" ? "deny" : { ".": table(user)["."] === "deny" ? "deny" : "read" };
    }
  }
  // 塞ぐ所はあとから置き、開けた所と同じ場所なら勝たせる
  const metadata = [o.cwd, ...o.worktrees].flatMap((d) => [d.join(".codex"), d.join(".agents")]);
  for (const p of [...o.scope.denyWrite, ...metadata]) put(p.toString(), "read");
  for (const p of [...o.scope.denyRead, o.hidden]) files[p.toString()] = "deny";

  const network = table(merged["network"]);
  const allow = (keys: readonly string[], user: Table) => {
    const denied = Object.keys(user).filter((k) => user[k] === "deny");
    return Object.fromEntries(
      keys.filter((k) => !denied.some((d) => toLower(d) === toLower(k))).map((k) => [k, "allow"]),
    );
  };
  const profile: Toml = {
    extends: name,
    filesystem: files,
    network: {
      enabled: true,
      allow_local_binding: false,
      dangerously_allow_all_unix_sockets: false,
      domains: allow(allowedDomains, table(network["domains"])),
      unix_sockets: allow(o.env.sockets, table(network["unix_sockets"])),
    },
  };
  return [
    "-c",
    `permissions.${profileName}=${toml(profile)}`,
    // プロファイルを定義するだけでは、利用者が選んでいないと codex が起動しない。利用者の古い書き方(sandbox_mode)にも勝つ
    "-c",
    `default_permissions=${toml(profileName)}`,
    "-c",
    `approval_policy=${toml(approvalPolicy)}`,
    // 通信の許可先は network_proxy が無いと効かない
    "--enable",
    "network_proxy",
  ];
}

const table = (v: unknown): Table => (isTable(v) ? v : {});

// 利用者の指定 user に access を重ねた値。user が中の場所ごとの表なら、表ごと置き換えずに中の禁止を残す。
function override(user: unknown, access: Access): Toml {
  if (user === "deny") return "deny";
  if (!isTable(user)) return access;
  const out: Record<string, Toml> = { ".": user["."] === "deny" ? "deny" : access };
  if (access === "read") {
    for (const [sub, v] of Object.entries(user)) if (v === "write") out[sub] = "read";
  }
  return out;
}

// 土台にするプロファイルの名前と、それを親までたどって重ねた中身。
function userBase(config: Table): { readonly name: string; readonly merged: Table } {
  const profiles = table(config["permissions"]);
  if (Object.hasOwn(profiles, profileName)) {
    throw cannotStart(
      `Codex の設定に、tsumugi が使う名前(${profileName})のプロファイルがあります。別の名前に変えてください`,
    );
  }
  const selected = config["default_permissions"] ?? defaultBase;
  if (typeof selected !== "string") throw cannotStart("Codex の設定の default_permissions を読めません");
  if (selected.startsWith(":")) return { name: defaultBase, merged: {} };
  const chain: Table[] = [];
  const seen = new Set<string>();
  let name: unknown = selected;
  while (typeof name === "string" && !name.startsWith(":")) {
    const p = Object.hasOwn(profiles, name) ? profiles[name] : undefined;
    if (!isTable(p) || seen.has(name)) {
      throw cannotStart(`Codex の設定のプロファイル ${quote(name)} を読めません`);
    }
    seen.add(name);
    chain.unshift(p);
    name = p["extends"];
  }
  return { name: selected, merged: chain.reduce(merge, {}) };
}

// 子(over)を親(base)に重ねる。表どうしは中身ごとに重ね、ほかは子で置き換える(Codex の merge_toml_values と同じ)。
// config/read は無い項目を null で返すので、飛ばす。
function merge(base: Table, over: Table): Table {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === null || v === undefined) continue;
    const prev = out[k];
    out[k] = isTable(prev) && isTable(v) ? merge(prev, v) : v;
  }
  return out;
}

async function refuseOpenSecrets(merged: Table, o: ProfileOptions): Promise<void> {
  const opened = Object.entries(table(merged["workspace_roots"])).flatMap(([p, on]) => (on === true ? [p] : []));
  for (const [p, v] of Object.entries(table(merged["filesystem"]))) {
    if (typeof v === "string" && v !== "deny") opened.push(p);
    for (const [sub, access] of Object.entries(table(v))) if (access !== "deny") opened.push(path.join(p, sub));
  }
  for (const secret of [...o.scope.denyRead, o.hidden]) {
    const real = await canonicalPath(secret.toString());
    const style = styleOf(secret.toString());
    for (const raw of opened) {
      const p = raw.startsWith("~/") ? path.join(homedir(), raw.slice(2)) : raw;
      if (!fspath.isAbs(p)) continue;
      // 記号より手前のフォルダまでを見る
      const parts = p.split(/[/\\]/);
      const glob = parts.findIndex((e) => /[*?[{]/.test(e));
      const at = await canonicalPath(glob < 0 ? p : parts.slice(0, glob).join(path.sep) || path.sep);
      if (real === "" || at === "" || touchesSecret(at, false, real, style)) {
        throw cannotStart(
          `Codex の設定のプロファイルが、リモート接続の鍵の置き場所を開けています(${quote(raw)})。外してください`,
        );
      }
    }
  }
}

// readConfig は codex を設定を読むためだけに起こし、利用者の設定(config/read の config)を返す。会話は始めない。
// 作業フォルダの .codex を混ぜないよう、cwd にはアプリのフォルダを渡す。env はプロセスの環境変数の全部。
// 読めなければ ConflictError。呼び出し元の取り消しは signal.reason で投げる。
export async function readConfig(
  bin: string,
  cwd: string,
  env: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<Table> {
  if (signal?.aborted) throw signal.reason;
  const limit = withTimeout(signal, configTimeout);
  try {
    const p = spawnGroup(bin, ["app-server"], { cwd, env });
    try {
      return await new Promise<Table>((resolve, reject) => {
        limit.addEventListener("abort", () => reject(limit.reason), { once: true });
        p.once("error", reject);
        p.once("exit", () => reject(new Error("codex が返事をせずに終わりました")));
        p.stderr.resume();
        const send = (m: unknown) => p.stdin.write(`${JSON.stringify(m)}\n`);
        createInterface({ input: p.stdout }).on("line", (line) => {
          const m = parse(line);
          if (m["id"] === 1 && m["error"] === undefined) {
            send({ method: "initialized" });
            send({ id: 2, method: "config/read", params: {} });
          } else if (m["id"] === 1 || m["id"] === 2) {
            const config = table(m["result"])["config"];
            if (isTable(config)) resolve(config);
            else reject(new Error(`codex が設定を返しません: ${line.slice(0, 500)}`));
          }
        });
        send({
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "tsumugi", version: "0" },
            capabilities: { experimentalApi: true, requestAttestation: false },
          },
        });
      });
    } finally {
      p.kill("SIGKILL");
    }
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    console.warn("Codex の設定を読めませんでした", { err: errorText(e) });
    throw cannotStart("Codex の設定を読めません。ターミナルで codex が起動するかを確かめてください", e);
  }
}

// JSON でない行は空の表にする(codex のほかの出力が混ざっても読み続ける)。
function parse(line: string): Table {
  try {
    return table(JSON.parse(line));
  } catch {
    return {};
  }
}
