// tailscale コマンドで、手元の待ち受けを tailnet の中にだけ公開する infra。
// 利用者がほかの用途で使っている serve の設定には触らない。
import { existsSync } from "node:fs";
import { ConflictError, errorText } from "../../domain/errors";
import { trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { exitStatus, withTimeout } from "../proc/proc";

const timeout = 15_000;

// PATH に無いときに見る、アプリ版が置く場所
const installed =
  process.platform === "win32"
    ? "C:\\Program Files\\Tailscale\\tailscale.exe"
    : "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

// Run は tailscale を流す。テストで差し替える。
export type Run = (args: readonly string[], signal: AbortSignal) => Promise<proc.RunResult>;

function command(): string {
  try {
    return proc.lookPath("tailscale");
  } catch (e) {
    if (existsSync(installed)) return installed;
    throw new ConflictError("Tailscale が見つかりません。インストールしてください", { cause: e });
  }
}

const runTailscale: Run = (args, signal) => proc.run(command(), args, { signal });

// tailscale serve status --json のうち、ここで見る所。何も公開していなければ {}。
type ServeStatus = {
  readonly TCP?: Readonly<Record<string, unknown>> | null;
  readonly Web?: Readonly<
    Record<string, { readonly Handlers?: Readonly<Record<string, { readonly Proxy?: string }>> | null }>
  > | null;
  readonly AllowFunnel?: Readonly<Record<string, boolean>> | null;
};

type Status = {
  readonly BackendState?: string;
  readonly Self?: { readonly DNSName?: string } | null;
  readonly CertDomains?: readonly string[] | null;
  readonly Peer?: Readonly<Record<string, { readonly DNSName?: unknown } | null>> | null;
};

export class Tailscale {
  readonly #run: Run;

  constructor(run: Run = runTailscale) {
    this.#run = run;
  }

  // expose は 127.0.0.1:<target> を https://<この PC の名前>:<port> で tailnet に出し、その名前を返す。
  // 公開が自分のものになる前に mark を待つ(落ちても、あとで消せるように)。断るときは呼ばない。
  // 同じポートをほかの設定が使っていれば、上書きせずに ConflictError で断る。すでに同じ設定なら何もしない。
  async expose(port: number, target: number, mark: () => Promise<void>, signal?: AbortSignal): Promise<string> {
    const status = await this.#json<Status>(["status", "--json"], signal);
    if (status.BackendState !== "Running") {
      throw new ConflictError("Tailscale につながっていません。Tailscale を起動してログインしてください");
    }
    const name = (status.Self?.DNSName ?? "").replace(/\.$/, "");
    if (name === "" || (status.CertDomains ?? []).length === 0) {
      throw new ConflictError(
        "Tailscale の HTTPS が無効です。Tailscale の管理画面の DNS で、MagicDNS と HTTPS Certificates を有効にしてください",
      );
    }
    switch (await this.#owner(port, target, signal)) {
      case "ours":
        await mark();
        return name;
      case "shared":
      case "other":
        throw new ConflictError(`ポート ${port} は、Tailscale の別の公開設定が使っています`);
      case "none":
        break;
    }
    await mark();
    await this.#call(["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${target}`], signal);
    return name;
  }

  // fullName は PC の名前だけの short から、証明書の効く長い名前(….ts.net)を引く。short は小文字で渡す。
  // 見つからないか、2 台に当たるか、出力を読めなければ、選ばずに、長い名前を入れるよう促す ConflictError にする。
  // status --json の Peer の形は実機で確かめていない。
  async fullName(short: string, signal?: AbortSignal): Promise<string> {
    const out = await this.#call(["status", "--json"], signal);
    let names: string[];
    try {
      const status = JSON.parse(out) as Status;
      names = Object.values(status.Peer ?? {}).flatMap((p) =>
        typeof p?.DNSName === "string" ? [p.DNSName.replace(/\.$/, "").toLowerCase()] : [],
      );
    } catch {
      names = [];
    }
    const [found, ...others] = names.filter((n) => n.startsWith(`${short}.`) && n.endsWith(".ts.net"));
    if (found === undefined) {
      throw new ConflictError(
        `${short} が tailnet に見つかりません。長い名前(例: ${short}.xxxx.ts.net)で入れてください`,
      );
    }
    if (others.length > 0) {
      throw new ConflictError(`${short} が 2 台以上あります。長い名前(例: ${short}.xxxx.ts.net)で入れてください`);
    }
    return found;
  }

  // unexpose は expose で足した分だけを消し、target への公開がもう無ければ true を返す。
  // 同じポートに利用者の設定が足されていれば、巻き込まないよう何も消さず、公開が残っているので false を返す。
  async unexpose(port: number, target: number, signal?: AbortSignal): Promise<boolean> {
    const owner = await this.#owner(port, target, signal);
    if (owner === "ours") await this.#call(["serve", `--https=${port}`, "off"], signal);
    return owner !== "shared";
  }

  // port を使っているのが、target への中継 1 つだけか(ours)、target への中継とほかの設定か(shared)、ほかの設定だけか(other)。
  // tailnet の外にも公開(Funnel)していれば、中継先が target だけでも shared とみなす。
  async #owner(
    port: number,
    target: number,
    signal: AbortSignal | undefined,
  ): Promise<"none" | "ours" | "shared" | "other"> {
    const s = await this.#json<ServeStatus>(["serve", "status", "--json"], signal);
    const suffix = `:${port}`;
    const webs = Object.entries(s.Web ?? {}).filter(([host]) => host.endsWith(suffix));
    if (s.TCP?.[String(port)] === undefined && webs.length === 0) return "none";
    const funnel = Object.entries(s.AllowFunnel ?? {}).some(([host, on]) => on && host.endsWith(suffix));
    const handlers = webs.flatMap(([, web]) => Object.entries(web.Handlers ?? {}));
    const [only] = handlers;
    const ours =
      !funnel && handlers.length === 1 && only?.[0] === "/" && only[1].Proxy === `http://127.0.0.1:${target}`;
    if (ours) return "ours";
    const tcp = s.TCP?.[String(port)] as { readonly TCPForward?: string } | undefined;
    const reaches =
      tcp?.TCPForward === `127.0.0.1:${target}` || handlers.some(([, h]) => h.Proxy === `http://127.0.0.1:${target}`);
    return reaches ? "shared" : "other";
  }

  async #json<T>(args: readonly string[], signal: AbortSignal | undefined): Promise<T> {
    const out = await this.#call(args, signal);
    try {
      return JSON.parse(out) as T;
    } catch (e) {
      throw new Error(`tailscale ${args.join(" ")}: 出力を読めません: ${errorText(e)}`, { cause: e });
    }
  }

  // 失敗は、利用者が手を打てるように tailscale の文を付けて ConflictError にする。取り消しは signal.reason のまま投げる。
  // 出力に PC の名前が入るので、ログには残さない。
  async #call(args: readonly string[], signal: AbortSignal | undefined): Promise<string> {
    const what = `tailscale ${args[0]}`;
    let r: proc.RunResult;
    try {
      r = await this.#run(args, withTimeout(signal, timeout));
    } catch (e) {
      if (signal?.aborted || e instanceof ConflictError) throw e;
      throw new ConflictError(`${what} を実行できません: ${errorText(e)}`, { cause: e });
    }
    if (r.code !== 0) {
      throw new ConflictError(`${what} が失敗しました: ${trimSpace(r.stderr) || exitStatus(r.code)}`);
    }
    return r.stdout;
  }
}
