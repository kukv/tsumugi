// git と gh のコマンドを呼ぶ infra。
import { realpathSync } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import type * as appoutcome from "../../app/outcome/service";
import type * as apptask from "../../app/task/git";
import * as branch from "../../domain/branch/branch";
import { ConflictError, errorText, NotFoundError, quote } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import type * as outcome from "../../domain/outcome/outcome";
import * as sandbox from "../../domain/sandbox/sandbox";
import { trimSpace } from "../../domain/strings";
import * as task from "../../domain/task/task";
import * as proc from "../proc/proc";
import { exitStatus, withTimeout } from "../proc/proc";
import * as basestore from "./base";
import { commandPaths, configEnv, expandHome } from "./hostplace";
import * as jail from "./jail";
import { checkLfs } from "./lfs";
import * as outcomeImpl from "./outcome";

export const remote = "origin";
// fetchTimeout は git fetch を待つ上限。ネットワークが詰まってもタスクの作成が終わるようにする。
const fetchTimeout = 60_000;
// missingTimeout は、部分 clone で足りないファイルの中身を取るのを待つ上限。全部のファイルを取ることがあるので、fetchTimeout より長くする。
const missingTimeout = 300_000;
// gitDirsTimeout は git の置き場を引く git rev-parse を待つ上限。起動が止まったままにならないようにする。
const gitDirsTimeout = 10_000;
// noReplace は refs/replace を無効にする。base の object を別の中身に差し替えられないようにする。
const noReplace: Readonly<Record<string, string>> = { GIT_NO_REPLACE_OBJECTS: "1" };
// git が終わったあと、子(ssh など)が受け継いだ出力が閉じられるのを待つ上限(2 秒)は proc の run が持つ。

// gh にデフォルトブランチを聞く関数(テストで差し替える)。
export type GhDefaultBranch = (dir: fspath.Abs, signal?: AbortSignal) => Promise<string>;

// Git は git コマンドで worktree とブランチを扱う。
export class Git implements apptask.Git, appoutcome.Git {
  // gh は origin/HEAD から分からないときのデフォルトブランチの問い合わせ(テストで差し替える)。
  private readonly gh: GhDefaultBranch;
  // jailer は本体に書く git を包む(リンク越しに .git や worktree の外へ書くのを止める)。
  private readonly jailer: jail.Jailer;
  // agentPlaces は、エージェントが書ける場所(全タスクの worktree と、専用キャッシュや一時フォルダ)。
  // 本体側で流す git(展開の checkout・fetch・branch -D・worktree add)で、ここを指すフックや filter を止めるのに使う。
  // main の配線で渡す。空なら何も止めない(配線前・テスト)。
  private readonly agentPlaces: () => Promise<readonly string[]>;
  // stores は、展開で読む object を写す置き場の親(エージェントは書けない)。無ければ worktree を作らない。
  private readonly stores: fspath.Abs | undefined;

  // jailRequired は、本体の git を包めないときに、素通しにせず失敗にすべきか(サンドボックスを使う
  // ワークスペースが 1 つでもあるか)。main の配線で渡す。包めると分かったら呼ばれない。
  constructor(
    gh: GhDefaultBranch = ghDefaultBranch,
    jailRequired: () => Promise<boolean> = async () => false,
    agentPlaces: () => Promise<readonly string[]> = async () => [],
    jailer: jail.Jailer = new jail.Jailer(proc.run, jailRequired),
    stores?: fspath.Abs,
  ) {
    this.gh = gh;
    this.jailer = jailer;
    this.agentPlaces = agentPlaces;
    this.stores = stores;
  }

  // hostConfigOff は、本体側で流す git で、エージェントの書ける場所を指すフックと filter.smudge/process だけ止める設定を返す。
  // 利用者の普段のフックと標準 LFS(PATH のコマンドや、書けない場所を指すもの)はそのまま動かす。指す先の判定は hostplace。
  private async hostConfigOff(dir: fspath.Abs, signal?: AbortSignal): Promise<[string, string][]> {
    const { commonDir } = await realDirs(dir, signal);
    return agentWritableConfigOff(dir, commonDir, await this.agentPlaces(), signal);
  }

  // guardNetworkConfig は、通信する git(fetch・ls-remote)を流す前に呼ぶ。外で動くコマンドの設定
  // (core.sshCommand・credential.*.helper・core.askPass)が、エージェントの書ける場所を指していれば断る。
  // 通信に要るので止められない(止める代わりに断る)。包まない ls-remote でも、書ける場所のプログラムを外で動かさないため。
  private async guardNetworkConfig(dir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    const places = await this.agentPlaces();
    if (places.length === 0) return;
    const { commonDir } = await realDirs(dir, signal);
    await refuseAgentWritableNetworkConfig(dir, commonDir, places, signal);
  }

  // prewarmJail は起動時に 1 回、包めるかを試す(理由はログに出る)。エージェントより先に呼ぶ。
  // 失敗や時間切れは覚えないので、あとの git で試し直される。
  prewarmJail(): void {
    void this.jailer.works().catch(() => {});
  }

  // sweepStores は、前に落ちたときに残った、展開用の置き場を消す。起動時に 1 回呼ぶ。
  sweepStores(): void {
    if (this.stores === undefined) return;
    void basestore.sweep(this.stores).catch((e: unknown) => {
      console.warn("展開に使った古い置き場を消せません", { err: errorText(e) });
    });
  }

  // writeGit は、書き込みのある git を jail(書ける場所を絞ったサンドボックス)で包んで流す。
  // 包めない環境では jail.Jailer が、サンドボックスが要るなら失敗、要らなければ包まずに流す。投げ方と戻りは runEnv と同じ。
  // core.fsmonitor は、どの本体側の git でも止める(エージェントの書ける場所のスクリプトを指しても動かさない)。
  private async writeGit(
    scope: jail.Jail,
    env: Readonly<Record<string, string>>,
    args: readonly string[],
    signal?: AbortSignal,
    stdin?: string,
  ): Promise<string> {
    const withFsmon = { ...env, ...configEnv([["core.fsmonitor", ""]], env) };
    let r: proc.RunResult;
    try {
      r = await this.jailer.run(scope, "git", args, {
        env: withFsmon,
        signal,
        ...(stdin === undefined ? {} : { stdin }),
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new Error(`git ${args.join(" ")}: ${errorText(e)}: `, { cause: e });
    }
    if (r.code !== 0) {
      throw new ExitError(`git ${args.join(" ")}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`, r.code);
    }
    return r.stdout;
  }

  // commonJail は、本体の共通の置き場(.git)だけ書ける包み。worktree 本体は開けない。
  // denyPointers が真なら、ほかの worktree の指し先も塞ぐ(worktree を作る・消す・prune では塞がない)。
  private async commonJail(repoDir: fspath.Abs, denyPointers: boolean, signal?: AbortSignal): Promise<jail.Jail> {
    const { commonDir } = await realDirs(repoDir, signal);
    const denied = [...guardedPaths(commonDir), ...(denyPointers ? await worktreePointers(commonDir) : [])];
    return { writable: [commonDir], denied };
  }

  // worktreeJail は、worktree で流す switch などの包み。openBody が真なら作業ファイルも書けるようにする
  // (ファイルが変わりうる switch --detach。switch -c は同じコミットなので開けない)。
  private async worktreeJail(worktree: fspath.Abs, openBody: boolean, signal?: AbortSignal): Promise<jail.Jail> {
    const { commonDir } = await realDirs(worktree, signal);
    const wt = realOf(worktree.toString());
    const writable = openBody ? [commonDir, wt] : [commonDir];
    return {
      writable,
      denied: [...guardedPaths(commonDir), ...(await worktreePointers(commonDir)), ...projectPaths(wt)],
    };
  }

  // fetch は追跡ブランチを更新する。FETCH_HEAD は書かない(--no-write-fetch-head)。
  // worktree の外で走るあとの git に、FETCH_HEAD をリンクに差し替えて外へ書かせる穴を 1 つ減らす。
  // 本体の .git だけ書ける包みで流す(リンク越しに .git の外へ書くのを止める)。
  async fetch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    await this.runFetch(repoDir, [], signal);
  }

  // runFetch は本体の .git だけ書ける包みで fetch を流す。追跡 ref の更新で動くフックや filter のうち、
  // エージェントの書ける場所を指すものは止める(hostConfigOff)。サブモジュールの中までは見ない
  // (--no-recurse-submodules。modules を塞ぐので、潜ると失敗する)。ssh は ControlMaster=no を足す
  // (包みの中では master を新しく張れないため。既につながっている master はそのまま使える)。
  // more は、足りない object を取るときに足す設定と標準入力。
  private async runFetch(
    repoDir: fspath.Abs,
    extra: readonly string[],
    signal: AbortSignal | undefined,
    more?: { readonly config: readonly [string, string][]; readonly stdin: string },
  ): Promise<void> {
    await this.guardNetworkConfig(repoDir, signal);
    const scope = await this.commonJail(repoDir, true, signal);
    const env = {
      ...configEnv([...(await this.hostConfigOff(repoDir, signal)), ...(more?.config ?? [])]),
      ...(await sshControlMasterOff(repoDir, signal)),
    };
    const args = [
      "-C",
      repoDir.toString(),
      "fetch",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      remote,
      ...extra,
    ];
    // more のときの上限は、呼ぶ側が signal に付ける
    await this.writeGit(scope, env, args, more === undefined ? withTimeout(signal, fetchTimeout) : signal, more?.stdin);
  }

  // defaultBranch は origin に直に聞いて(ls-remote --symref HEAD)デフォルトブランチを返す。
  // ローカルの origin/HEAD は改ざんされうるので見ない。symref が取れなければ gh に聞く。どちらもだめなら NotFoundError。
  async defaultBranch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<branch.Name> {
    // ls-remote も通信する(書ける場所の sshCommand/helper/askPass を外で動かしうる)。流す前に断る。
    // 断りは try の外で投げる(try の catch は ls-remote の失敗を飲んで gh に回すので、中で投げると握り潰される)。
    await this.guardNetworkConfig(repoDir, signal);
    try {
      const lsArgs = ["-C", repoDir.toString(), "ls-remote", "--symref", remote, "HEAD"];
      const out = await run(lsArgs, withTimeout(signal, fetchTimeout));
      const name = symrefBranch(out);
      if (name !== undefined) return branch.newName(name);
    } catch {
      // 取り消されたら gh に聞かずに、取り消しのエラーで終わる
      if (signal?.aborted) throw signal.reason;
    }
    let out: string;
    try {
      out = await this.gh(repoDir, signal);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw new NotFoundError(`default branch of ${repoDir.toString()}: ${errorText(e)}`, { cause: e });
    }
    try {
      return branch.newName(trimSpace(out));
    } catch (e) {
      throw new NotFoundError(`default branch of ${repoDir.toString()}: ${errorText(e)}`, { cause: e });
    }
  }

  // remoteBranches は origin のブランチを名前順で返す(for-each-ref の並び)。
  async remoteBranches(repoDir: fspath.Abs, signal?: AbortSignal): Promise<branch.Name[]> {
    const out = await run(
      ["-C", repoDir.toString(), "for-each-ref", "--format=%(refname)", `refs/remotes/${remote}/`],
      signal,
    );
    const names: branch.Name[] = [];
    for (const line of out.split("\n")) {
      const short = trimPrefix(trimSpace(line), `refs/remotes/${remote}/`);
      if (short === "" || short === "HEAD") continue;
      try {
        names.push(branch.newName(short));
      } catch {
        // ブランチ名として使えないものは飛ばす
      }
    }
    return names;
  }

  // branchExists はローカルか origin にブランチがあるかを返す。
  async branchExists(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<boolean> {
    for (const ref of [`refs/heads/${b.toString()}`, `refs/remotes/${remote}/${b.toString()}`]) {
      if (await showRef(repoDir, ref, signal)) return true;
    }
    return false;
  }

  // remoteCommit は origin に直に聞いて base の先端コミットの SHA を返す。
  // ローカルの追跡 ref は改ざんされうるので使わない。origin に base が無ければ ConflictError。
  // 通信するので、書ける場所の sshCommand/helper/askPass を外で動かさないよう、流す前に断る。
  async remoteCommit(repoDir: fspath.Abs, base: branch.Name, signal?: AbortSignal): Promise<string> {
    await this.guardNetworkConfig(repoDir, signal);
    const ref = `refs/heads/${base.toString()}`;
    const args = ["-C", repoDir.toString(), "ls-remote", remote, ref];
    const out = await run(args, withTimeout(signal, fetchTimeout));
    // 出力は "<SHA>\t<ref>" の行。参照の名前を完全な一致で選ぶ。
    const [sha = ""] =
      out
        .split("\n")
        .map((line) => trimSpace(line).split("\t"))
        .find(([, got]) => got === ref) ?? [];
    if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(sha)) {
      throw new ConflictError(`${base.toString()} が origin に見つかりません`);
    }
    return sha;
  }

  // headCommit は worktree の HEAD のコミットの SHA を返す(ブランチの上でも detached でも)。
  async headCommit(worktree: fspath.Abs, signal?: AbortSignal): Promise<string> {
    return trimSpace(await run(["-C", worktree.toString(), "rev-parse", "--verify", "HEAD"], signal));
  }

  // addDetachedWorktree は base の先端から detached の worktree を作る。
  // 元にするコミットは、エージェントが書き換えられるローカルの追跡 ref(refs/remotes/origin/*)からでなく、
  // origin に直に聞いた SHA にする(重い 2)。改ざんされた base を worktree に展開させない。
  // 手順: ①ls-remote で権威ある SHA を取る ②その SHA の objects を取り寄せ追跡ブランチも更新する
  // ③そのコミット 1 つ分を tsumugi の置き場に写す(中身の確かめを兼ねる。base.ts) ④置き場の object だけを読んで worktree を作る。
  // 本体の objects はいつでも差し替えられるので、展開では借り先にもしない。
  // 差し替えられているか、force push などで SHA が手元に来ていなければ、写しが失敗する。worktree には何も書かれない。
  async addDetachedWorktree(
    repoDir: fspath.Abs,
    path: fspath.Abs,
    base: branch.Name,
    signal?: AbortSignal,
  ): Promise<void> {
    const { stores } = this;
    if (stores === undefined) throw new Error("展開に使う置き場がありません");
    const sha = await this.remoteCommit(repoDir, base, signal);
    // refs/heads/<base> を取る(同名のタグと取り違えない)。追跡ブランチの更新は今までどおり効く。
    const fetchRef = `refs/heads/${base.toString()}`;
    await this.runFetch(repoDir, [fetchRef], signal);
    try {
      await basestore.withStore(stores, async (store) => {
        await this.fillStore(store, repoDir, sha, signal);
        await this.expand(repoDir, path, sha, store, signal);
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw basestore.noSpace(e) ?? e;
    }
  }

  // fillStore は、本体から sha のコミット 1 つ分を store に写す。store だけを書ける包みで流す。
  private async fillStore(store: string, repoDir: fspath.Abs, sha: string, signal?: AbortSignal): Promise<void> {
    const partial = (await configEntries(repoDir, "remote", signal)).some(([key]) => key.endsWith(".promisor"));
    if (partial) await this.fetchMissing(repoDir, sha, signal);
    const scope: jail.Jail = { writable: [realOf(store)], denied: [] };
    const off: [string, string][] = [["core.fsmonitor", ""], ...(await hooksOff(repoDir, signal))];
    await basestore.fill(store, repoDir, sha, off, (env, args) => this.jailer.run(scope, "git", args, { env, signal }));
  }

  // fetchMissing は、部分 clone の本体に、sha のコミット 1 つ分で足りない object を origin から取っておく。
  // git に任せて途中で取らせると、フックを止める設定が届かない git が取りに行くので、ほかの fetch と同じ守りで先に取る。
  // tree が無いとその先が分からないので、足りないものが無くなるまでくり返す。残れば、あとの写しが失敗する。
  private async fetchMissing(repoDir: fspath.Abs, sha: string, signal?: AbortSignal): Promise<void> {
    const limited = withTimeout(signal, missingTimeout);
    for (let round = 0; round < 10; round++) {
      const list = ["-C", repoDir.toString(), "rev-list", "--objects", "--no-walk", "--missing=print", sha];
      const out = await runEnv({ ...noReplace, GIT_NO_LAZY_FETCH: "1" }, list, signal);
      const missing = out.split("\n").flatMap((line) => (line.startsWith("?") ? [line.slice(1)] : []));
      if (missing.length === 0) return;
      try {
        await this.runFetch(repoDir, ["--no-filter", "--no-tags", "--no-auto-maintenance", "--stdin"], limited, {
          config: [["fetch.negotiationAlgorithm", "noop"]],
          stdin: missing.map((id) => `${id}\n`).join(""),
        });
      } catch (e) {
        if (signal?.aborted || e instanceof ConflictError) throw e;
        console.error("部分 clone で足りない object を取れません", { sha, count: missing.length, err: errorText(e) });
        const late = limited.aborted ? `(${missingTimeout / 60_000} 分で終わりませんでした)` : "";
        throw (
          basestore.noSpace(e) ??
          new ConflictError(`足りないファイルの中身を origin から取れません${late}`, { cause: e })
        );
      }
    }
  }

  // expand は、store の object だけを読んで、path に sha の detached の worktree を作る。
  private async expand(
    repoDir: fspath.Abs,
    path: fspath.Abs,
    sha: string,
    store: string,
    signal?: AbortSignal,
  ): Promise<void> {
    // 部分 clone でも、展開の途中で origin に取りに行かせない(要る object は置き場にそろっている)。
    const fromStore = {
      ...noReplace,
      GIT_OBJECT_DIRECTORY: `${store}/objects`,
      GIT_NO_LAZY_FETCH: "1",
      ...plainMessages(),
    };
    // worktree の admin(共通の置き場の worktrees/<名前>)と .git ファイルの作成だけ包む。
    // 展開(checkout)は包まない: 利用者の LFS・filter・post-checkout フックがキャッシュやホームに書くため。
    // 新しい worktree の中身は origin で確かめたコミットのものなので、展開でそれらを今までどおり動かしてよい。
    // 作る worktree の空フォルダを、全部の OS で先に作って実パスを確かめる(git に親を作らせないため。下の関数参照)。
    // 先回りでリンクや、もとからあるフォルダ・ファイルがあれば、mkdir(すでにあれば失敗)で弾いて断る(消さない)。
    // これで、失敗や取り消しの片づけで消すのは、自分で作ったフォルダだけになる(item b)。
    await preCreateWorktreeDir(path);
    try {
      const { commonDir } = await realDirs(repoDir, signal);
      const addScope: jail.Jail = {
        writable: [commonDir, realNewPath(path)],
        denied: [...guardedPaths(commonDir), ...(await worktreePointers(commonDir))],
      };
      const addArgs = ["-C", repoDir.toString(), "worktree", "add", "--no-checkout", "--detach", path.toString(), sha];
      await this.writeGit(
        addScope,
        { ...fromStore, ...configEnv(await this.hostConfigOff(repoDir, signal)) },
        addArgs,
        signal,
      );
      // 展開(checkout)。包みの外。core.fsmonitor は止める(包みを通らないので writeGit では止まらない)。
      // worktree add と checkout を分けたので、普通に展開すると post-checkout の第1引数が 0 の並びにならず、
      // 「新しい worktree のときだけ動く」フックが動かない。git hook run のある git では展開でフックを止め、
      // index の確定のあとに post-checkout を 0 の並びで自分で流す(普段のフックは動く。1回だけ)。
      // git hook run の無い古い git(〜2.35)では、フックは止めず git に展開で動かさせる(第1引数は 0 にならない。下でログ)。
      // どちらの経路でも、エージェントの書ける場所を指す filter と、書ける場所の core.sshCommand/credential は hostConfigOff で
      // 遮断・拒否する。新しい git ではそれに加えてフックを全部止め(展開での自動の post-checkout を抑え)、あとで自分で流す。
      const newGit = await hasGitHookRun(signal);
      const hostOff = await this.hostConfigOff(path, signal);
      const checkoutHooks = newGit ? [...hostOff, ...(await hooksOff(path, signal))] : hostOff;
      const checkoutOff = configEnv([["core.fsmonitor", ""], ...checkoutHooks]);
      // --no-recurse-submodules: submodule.recurse=true のとき、取得済みのサブモジュールを展開で潜って
      // 中のリポの設定の命令を動かさないため(modules を塞ぐので潜ると失敗する退行もふせぐ。item 2)。
      const checkoutArgs = ["-C", path.toString(), "checkout", "--no-recurse-submodules"];
      // GIT_OBJECT_DIRECTORY は filter にも渡る。置き場に過去のコミットは無いので、filter が履歴を読むと失敗する(了承済み)。
      const checkout = await execGit({ ...fromStore, ...checkoutOff }, checkoutArgs, signal);
      if (checkout.code !== 0) {
        const why = `${exitStatus(checkout.code)}: ${trimSpace(checkout.stderr)}`;
        throw new ExitError(`git ${checkoutArgs.join(" ")}: ${why}`, checkout.code);
      }
      await requireWritten(path, checkout.stderr, signal);
      await checkLfs(path, sha, (args, stdin) => readStore(store, args, stdin, signal), signal);
      // 独自の変換 filter があると、展開直後は racy git で、あとの status が中身を見直して「変更あり」に見え続ける。
      // 次の秒まで待って、独自 filter を動かして index を確定させる(エージェントの起動より前。ここは spawn の最中)。
      await this.settleIndex(path, signal);
      if (newGit) await this.runPostCheckout(path, sha, signal);
      else {
        console.warn(
          "git hook run の無い古い git なので、post-checkout の第1引数を 0 の並びにできません(普段のフックは動きます)",
          {
            worktree: path.toString(),
          },
        );
      }
    } catch (e) {
      // 展開に失敗・取り消しのときは、worktree 本体と、worktree add が書いた .git/worktrees の登録を片づける。
      // 消すフォルダは preCreateWorktreeDir で自分が作ったものだけ(もとからあればそこで断っていて、ここには来ない。item b)。
      // 片づけの prune には、取り消し済みの signal を渡さない(渡すと writeGit が即 abort で片づかない)。
      // 代わりに時間の上限だけ付ける(詰まっても tasks の片づけが止まらないように。item a)。
      await rm(path.toString(), { recursive: true, force: true }).catch(() => {});
      await this.pruneWorktrees(repoDir, withTimeout(undefined, fetchTimeout)).catch(() => {});
      throw e;
    }
  }

  // runPostCheckout は、展開のあとに post-checkout フックを git worktree add と同じ引数(前=0の並び、後=SHA、flag=1)で流す。
  // 包みの外(フックはキャッシュ・ホームに書く)。エージェントの書ける場所を指すフックは止める。worktree を作業フォルダにする。
  // 失敗の扱いは分ける前の git worktree add にそろえる(post-checkout の exit がコマンドの exit になるので、runEnv が投げて
  // 展開失敗として片づけに回る)。--ignore-missing でフックが無ければ 0 で終わる。
  private async runPostCheckout(worktree: fspath.Abs, sha: string, signal?: AbortSignal): Promise<void> {
    const zeros = await zeroOid(worktree, signal);
    // 包みの外で流すので、ほかの本体側 git と同じく core.fsmonitor も空にする(書ける場所のスクリプトを動かさない。item e)。
    const off = configEnv([["core.fsmonitor", ""], ...(await this.hostConfigOff(worktree, signal))]);
    const args = ["-C", worktree.toString(), "hook", "run", "--ignore-missing", "post-checkout", "--", zeros, sha, "1"];
    await runEnv(off, args, signal);
  }

  // settleIndex は、独自の変換 filter があるとき、展開直後の racy git を落ち着かせる。
  // 展開で書いたファイルの mtime が index の書き込みと同じ秒だと、あとの status(filter を止める)が中身を見直して
  // 「変更あり」に見せる。次の秒まで待って index を書き直すと、以降は stat で足りて見直さなくなる。
  // 確定は独自 filter を動かして行う(変換後の中身で index の stat を更新する)。filter を止めたまま refresh すると、
  // git は変換前の中身と比べて「違う」とみなし、その項目の大きさを 0 にして要確認の印を付けてしまう(確定にならない)。
  // 止めるのは本体側 git と同じく、エージェントの書ける場所を指す filter だけ(それらのファイルは「変更あり」に見える。了承済み)。
  // 独自 filter の無いリポ(標準 LFS だけ・無し)では何もしない。
  private async settleIndex(worktree: fspath.Abs, signal?: AbortSignal): Promise<void> {
    if ((await filtersOff(worktree, signal)).length === 0) return;
    const start = Math.floor(Date.now() / 1000);
    while (Math.floor(Date.now() / 1000) <= start) {
      if (signal?.aborted) throw signal.reason;
      await new Promise((r) => setTimeout(r, 120));
    }
    const env = configEnv([["core.fsmonitor", ""], ...(await this.hostConfigOff(worktree, signal))]);
    // --refresh は落ち着いていない項目があると非 0 で知らせるが、ここは index を書き直すのが目的なので戻り値は見ない。
    const args = ["--no-optional-locks", "-C", worktree.toString(), "update-index", "--refresh", "--force-write-index"];
    await execGit(env, args, signal);
  }

  // switchCreate は worktree に新しいブランチを切る(同じコミットのまま)。
  // 同じコミットなので git は clean/smudge を動かさないが、エージェントが書き換えられるフックは動かさない
  // (core.hooksPath が worktree の中を指すと、アプリの switch がそのフックをサンドボックスの外で動かすため)。
  // 本体の .git だけ書ける包みで流す(worktree 本体は開けない。作業ファイルは変わらない)。
  // 途中で取り消されるなどして失敗したら、この呼び出しで切れたブランチを残さずに投げる(同じ名前でやり直せるように)。
  async switchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    const existed = await localBranchExists(worktree, b, signal);
    const scope = await this.worktreeJail(worktree, false, signal);
    const env = configEnv(await hooksOff(worktree, signal));
    try {
      await this.writeGit(scope, env, ["-C", worktree.toString(), "switch", "-c", b.toString()], signal);
    } catch (e) {
      if (!existed) {
        await this.dropHalfCreated(worktree, b).catch((err: unknown) => {
          console.error("切りかけのブランチを片づけられません", { branch: b.toString(), err: errorText(err) });
        });
      }
      throw e;
    }
  }

  // dropHalfCreated は、失敗した switchCreate が b を切っていれば取り消す。片づけは取り消さない。
  // b が HEAD と違うコミットを指していれば、ほかで作られたものとみなして残す。
  private async dropHalfCreated(worktree: fspath.Abs, b: branch.Name): Promise<void> {
    if (!(await localBranchExists(worktree, b))) return;
    const ref = `refs/heads/${b.toString()}`;
    const head = trimSpace(await run(["-C", worktree.toString(), "rev-parse", "--symbolic-full-name", "HEAD"]));
    if (head === ref) return this.undoSwitchCreate(worktree, b);
    const tip = trimSpace(await run(["-C", worktree.toString(), "rev-parse", "--verify", ref]));
    if (tip === (await this.headCommit(worktree))) await this.deleteBranchJailed(worktree, b);
  }

  // undoSwitchCreate は worktree を今のコミットのまま detached にして、b を消す。
  // HEAD が b と同じコミットを指したまま残るので、b を消してもコミットは失わない。
  // 同じコミットへの detach なのでファイルは変わらず clean/smudge は動かないが、エージェントが書き換えられるフック
  // (core.hooksPath が worktree の中を指す場合)と、branch -D の reference-transaction フックは動かさない。包みで流す。
  // --quiet --no-recurse-submodules を付け、submodule.recurse の設定でも git にサブモジュールの中を
  // 見させない(中のリポの設定の命令が動く。--quiet は切り替えのあとの変更の一覧を出させない)。
  async undoSwitchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    const head = await run(["-C", worktree.toString(), "symbolic-ref", "HEAD"], signal);
    const got = trimSpace(head);
    if (got !== `refs/heads/${b.toString()}`) {
      throw new Error(`${worktree.toString()} は ${b.toString()} ではなく ${got} にいるため、取り消せません`);
    }
    const scope = await this.worktreeJail(worktree, false, signal);
    const env = configEnv(await hooksOff(worktree, signal));
    const detachArgs = ["-C", worktree.toString(), "switch", "--quiet", "--no-recurse-submodules", "--detach"];
    await this.writeGit(scope, env, detachArgs, signal);
    await this.writeGit(scope, env, ["-C", worktree.toString(), "branch", "-D", b.toString()], signal);
  }

  // dirtiness は未コミットの変更と、origin のどこにも無いコミットの数を返す。
  // 中身のあるサブモジュールは、中を確かめられないので(uncommittedFiles を参照)、変更があるかもしれないものとして未コミットの変更に足す。
  // 足さないと、中だけの変更が、worktree を消すときに警告なしに消える。
  async dirtiness(worktree: fspath.Abs, signal?: AbortSignal): Promise<task.Dirtiness> {
    const submodules = await filledSubmodules(worktree, signal);
    const uncommitted = [
      ...(await uncommittedFiles(worktree, signal)),
      ...submodules.map((p) => `${p}: サブモジュールの中は確かめていません`),
    ];
    const unpushed = await countUnpushed(worktree, "HEAD", signal);
    return new task.Dirtiness({ uncommitted, unpushed });
  }

  // branchDirtiness は worktree が無いときに、本体の checkout で b のコミットのうち origin のどこにも無いものを数える。
  // 未コミットの変更は worktree と一緒に消えているので無しとする。b が無ければ 0。
  async branchDirtiness(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<task.Dirtiness> {
    if (!(await localBranchExists(repoDir, b, signal))) {
      return new task.Dirtiness({ uncommitted: [] });
    }
    const unpushed = await countUnpushed(repoDir, `refs/heads/${b.toString()}`, signal);
    return new task.Dirtiness({ uncommitted: [], unpushed });
  }

  // removeWorktree は worktree とその admin(共通の置き場の worktrees/<名前>)を消す。呼び出し元はいつも force。
  // Linux: bubblewrap は worktree を bind マウントするので、force で消すとき中から git はマウント点を rmdir できず、
  //   親も読み取り専用で消せない。そこで force は worktree 本体を node で消し(根がリンクでもたどらず、リンクそのものを
  //   消す)、admin は包んだ prune で消す(prune は本体のファイルとブランチに触れず、消えた登録だけを変える)。
  //   force なし(本番には無い。未コミットやサブモジュールがあれば消さない確認)は worktree を bind せずに git worktree
  //   remove を流す。git はファイルに触れる前に断るので、断りの理由と exit status がそのまま返る。
  // mac/Windows: 包みは実体のパスで判断する(bind でない)ので、worktree 本体と admin を開けて git worktree remove で消す。
  async removeWorktree(repoDir: fspath.Abs, path: fspath.Abs, force: boolean, signal?: AbortSignal): Promise<void> {
    const { commonDir } = await realDirs(repoDir, signal);
    if (process.platform === "linux") {
      const scope: jail.Jail = { writable: [commonDir], denied: guardedPaths(commonDir) };
      if (!force) {
        await this.writeGit(scope, {}, ["-C", repoDir.toString(), "worktree", "remove", path.toString()], signal);
        return;
      }
      // git worktree remove --force はロックした worktree を消さない。node で消す前に、同じく断る。
      const admin = trimSpace(await run(["-C", path.toString(), "rev-parse", "--absolute-git-dir"], signal));
      if (
        await stat(`${admin}/locked`).then(
          () => true,
          () => false,
        )
      ) {
        throw new ConflictError(`ロックされた worktree は消せません: ${path.toString()}`);
      }
      await rm(path.toString(), { recursive: true, force: true });
      await this.writeGit(scope, {}, ["-C", repoDir.toString(), "worktree", "prune"], signal);
      return;
    }
    const scope: jail.Jail = { writable: [commonDir, realNewPath(path)], denied: guardedPaths(commonDir) };
    const args = ["-C", repoDir.toString(), "worktree", "remove"];
    if (force) args.push("--force");
    await this.writeGit(scope, {}, [...args, path.toString()], signal);
  }

  // pruneWorktrees はディレクトリが無くなった worktree の登録を消す。.git/worktrees の登録だけを変え、本体のファイルとブランチには触れない。
  // 同じリポの、ほかの消えた worktree の登録も一緒に消える。消えた登録に書く(消す)ので、指し先は塞がない。
  async pruneWorktrees(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    const { commonDir } = await realDirs(repoDir, signal);
    const scope: jail.Jail = { writable: [commonDir], denied: guardedPaths(commonDir) };
    await this.writeGit(scope, {}, ["-C", repoDir.toString(), "worktree", "prune"], signal);
  }

  // deleteBranchIfMerged は b が origin/<base> に取り込み済みのときだけ b を消し、消したかを返す。
  // b がすでに無ければ消し済みとして false を返す。
  async deleteBranchIfMerged(
    repoDir: fspath.Abs,
    b: branch.Name,
    base: branch.Name,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (b.equals(base)) return false;
    if (!(await localBranchExists(repoDir, b, signal))) return false;
    // タグなど同名の ref と取り違えないよう、完全な ref 名で比べる
    try {
      await run(
        [
          "-C",
          repoDir.toString(),
          "merge-base",
          "--is-ancestor",
          `refs/heads/${b.toString()}`,
          `refs/remotes/${remote}/${base.toString()}`,
        ],
        signal,
      );
    } catch (e) {
      if (exitCode(e) === 1) return false;
      throw e;
    }
    await this.deleteBranchJailed(repoDir, b, signal);
    return true;
  }

  // deleteBranch は取り込み済みかを見ずに b を消す。b がすでに無ければ何もしない。
  async deleteBranch(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    if (!(await localBranchExists(repoDir, b, signal))) return;
    await this.deleteBranchJailed(repoDir, b, signal);
  }

  // deleteBranchJailed は本体で branch -D を包んで流す。ref の更新だけなので本体の .git だけ開け、ほかの worktree の指し先も塞ぐ。
  // ref の更新で reference-transaction フックが動きうるので、エージェントの書ける場所を絶対パスで指すフックは止める。
  // 私たちのブランチは detached HEAD から切るので branch.<名前> の設定の節は無く、branch -D は config に書かない(塞いでも失敗しない)。
  private async deleteBranchJailed(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    const scope = await this.commonJail(repoDir, true, signal);
    const off = configEnv(await this.hostConfigOff(repoDir, signal));
    await this.writeGit(scope, off, ["-C", repoDir.toString(), "branch", "-D", b.toString()], signal);
  }

  // gitDirs は worktree の git の置き場と、本体と共通の置き場を絶対パスで返す。
  // 失敗は、起動できない理由を画面に出せるよう ConflictError で包む。理由は git の標準エラーだけにし、
  // 流したコマンドと worktree のパスは載せない(全文はログに出す)。取り消しは signal.reason をそのまま投げる。
  async gitDirs(worktree: fspath.Abs, signal?: AbortSignal): Promise<sandbox.GitDirs> {
    const args = ["-C", worktree.toString(), "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];
    let r: proc.RunResult;
    try {
      r = await execGit({}, args, withTimeout(signal, gitDirsTimeout));
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      console.error("git の置き場を引けません", { args, err: errorText(e) });
      throw new ConflictError(`git ディレクトリを取得できません: ${errorText(e)}`, { cause: e });
    }
    const [gitDir, commonDir] = r.stdout.split("\n").map(trimSpace);
    if (r.code !== 0 || gitDir === undefined || commonDir === undefined) {
      console.error("git の置き場を引けません", { args, code: r.code, stdout: r.stdout, stderr: r.stderr });
      const reason = r.code !== 0 ? trimSpace(r.stderr) : "git rev-parse の出力が足りません";
      throw new ConflictError(`git ディレクトリを取得できません: ${reason}`);
    }
    return { gitDir: fspath.newAbs(gitDir), commonDir: fspath.newAbs(commonDir) };
  }

  // 以下、本体は outcome.ts にある。

  changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<outcome.Changes> {
    return outcomeImpl.changes(worktree, b, base, signal);
  }
}

async function ghDefaultBranch(dir: fspath.Abs, signal?: AbortSignal): Promise<string> {
  let r: proc.RunResult;
  try {
    r = await proc.run("gh", ["repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"], {
      cwd: dir.toString(),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(`gh repo view: ${errorText(e)}: `, { cause: e });
  }
  if (r.code !== 0) {
    throw new Error(`gh repo view: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`);
  }
  return r.stdout;
}

// git が 0 以外で終わったこと。exitCode は終了コード。
class ExitError extends Error {
  readonly exitCode: number;

  constructor(msg: string, exitCode: number) {
    super(msg);
    this.name = "ExitError";
    this.exitCode = exitCode;
  }
}

// e が git の 0 以外の終わりなら終了コードを、それ以外(起動の失敗や取り消し)なら -1 を返す。
export function exitCode(e: unknown): number {
  return e instanceof ExitError ? e.exitCode : -1;
}

// run は git を実行して標準出力をそのまま返す。0 以外で終わったら ExitError を投げる(テストからも使う)。
export function run(args: readonly string[], signal?: AbortSignal): Promise<string> {
  return runEnv({}, args, signal);
}

// runEnv は run に、このプロセスの環境変数へ足すものを渡せるようにしたもの。
// 投げる文は「git <引数>: <理由>: <標準エラー>」。取り消されたときは signal.reason をそのまま投げる。
export async function runEnv(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  let r: proc.RunResult;
  try {
    r = await execGit(env, args, signal);
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(`git ${args.join(" ")}: ${errorText(e)}: `, { cause: e });
  }
  if (r.code !== 0) {
    throw new ExitError(`git ${args.join(" ")}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`, r.code);
  }
  return r.stdout;
}

// execGit は git を実行して、標準出力、標準エラー、終了コードをそのまま返す。
// 子が出力を持ったまま残っても、proc の run が 2 秒で待つのをやめて成功として返す。
function execGit(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<proc.RunResult> {
  return proc.run("git", args, { env, signal });
}

// --- jail(本体に書く git を包む)のための場所の算出 ---

// realDirs は dir の git の置き場を、リンクを解いた実体のパスで返す。rev-parse の出力が足りなければ ConflictError。
async function realDirs(dir: fspath.Abs, signal?: AbortSignal): Promise<{ gitDir: string; commonDir: string }> {
  const args = ["-C", dir.toString(), "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];
  const r = await execGit({}, args, withTimeout(signal, gitDirsTimeout));
  const [gitDir, commonDir] = r.stdout.split("\n").map(trimSpace);
  if (r.code !== 0 || !gitDir || !commonDir) {
    const reason = r.code !== 0 ? trimSpace(r.stderr) : "git rev-parse の出力が足りません";
    throw new ConflictError(`git ディレクトリを取得できません: ${reason}`);
  }
  return { gitDir: realOf(gitDir), commonDir: realOf(commonDir) };
}

// realOf はリンクを解いた実体のパス。解けなければそのまま返す(seatbelt/bwrap は実体で判断する)。
function realOf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

// realNewPath は、まだ無いパス(作る worktree)の実体のパス。親はあるので、親の実体に名前を足す。
function realNewPath(p: fspath.Abs): string {
  const s = p.toString();
  return path.join(realOf(path.dirname(s)), path.basename(s));
}

// preCreateWorktreeDir は、作る worktree の空フォルダを全部の OS で先に用意し、実パスが期待どおりかを確かめる。
// 包む OS(mac/Linux)では、包みの writable が worktree のパスそのものだけなので、git にフォルダを mkdir させると
// その親(writable の外)への書き込みが要って拒否される。先に空フォルダを作れば、git は中の .git を書くだけで済む。
// Linux の bubblewrap も --bind の元が無いと落ちる。Windows は包まないが、ここで先作りして、もとからあるフォルダを
// 失敗や取り消しの片づけで消さないようにする(自分で作ったものだけを消せる。item b)。
// 親(タスクのフォルダ)は recursive に用意する。worktree のパス自体は recursive を付けずに作り、
// すでに何か(先回りのリンクも、もとからのフォルダ・ファイルも)あれば mkdir が失敗するので、そこは消さずに断る。
async function preCreateWorktreeDir(p: fspath.Abs): Promise<void> {
  await mkdir(path.dirname(p.toString()), { recursive: true });
  try {
    await mkdir(p.toString(), { recursive: false });
  } catch (e) {
    throw new ConflictError(`worktree を作る場所を用意できません(すでに何かあります): ${p.toString()}`, { cause: e });
  }
  if (realOf(p.toString()) !== realNewPath(p)) {
    // ここで消すのは、直前の mkdir で自分が作ったフォルダ(先回りでリンクに差し替えられた場合)。
    await rm(p.toString(), { recursive: true, force: true }).catch(() => {});
    throw new ConflictError(`worktree を作る場所の実パスが想定と違います: ${p.toString()}`);
  }
}

// hasGitHookRun は、この git に `git hook run` があるか(2.36 以降)。展開の post-checkout を自分で流せるかの判定。
async function hasGitHookRun(signal?: AbortSignal): Promise<boolean> {
  const r = await execGit({}, ["--version"], signal);
  const m = /(\d+)\.(\d+)/.exec(r.stdout);
  if (!m?.[1] || !m[2]) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > 2 || (major === 2 && minor >= 36);
}

// zeroOid は、この worktree の object-format に合わせた全部 0 の oid(sha1=40, sha256=64 桁)。post-checkout の「前の HEAD」。
async function zeroOid(dir: fspath.Abs, signal?: AbortSignal): Promise<string> {
  const r = await execGit({}, ["-C", dir.toString(), "rev-parse", "--show-object-format"], signal);
  return "0".repeat(r.code === 0 && trimSpace(r.stdout) === "sha256" ? 64 : 40);
}

// sshControlMasterOff は、包んだ fetch の ssh に ` -o ControlMaster=no` を足した GIT_SSH_COMMAND を返す(要らなければ {})。
// 包みは pid の名前空間などを分けるので、新しく master を張ろうとすると失敗する(既につながっている master は使える)。
// 既存の GIT_SSH_COMMAND、無ければ本体で効く core.sshCommand、無ければ ssh を土台にし、既存の値は捨てない。
// 足すのは包む OS(mac・Linux)でだけ。Windows は包まないので master を張れて、ControlMaster を触る必要が無い(item c)。
// OpenSSH でないもの(-o の付け方が違う)には何も足さない: GIT_SSH、GIT_SSH_VARIANT か ssh.variant が ssh/auto 以外、
// 土台のプログラムが plink/putty 系(git の auto 判定と同じ)のとき。
async function sshControlMasterOff(dir: fspath.Abs, signal?: AbortSignal): Promise<Record<string, string>> {
  if (process.platform !== "darwin" && process.platform !== "linux") return {};
  if ((process.env["GIT_SSH"] ?? "") !== "") return {};
  const variant = (process.env["GIT_SSH_VARIANT"] ?? "") || ((await configGet(dir, "ssh.variant", signal)) ?? "");
  if (variant !== "" && variant !== "ssh" && variant !== "auto") return {};
  const fromEnv = process.env["GIT_SSH_COMMAND"] ?? "";
  const base = fromEnv !== "" ? fromEnv : ((await configGet(dir, "core.sshCommand", signal)) ?? "ssh");
  if (looksLikePutty(base)) return {};
  return { GIT_SSH_COMMAND: `${base} -o ControlMaster=no` };
}

// looksLikePutty は、ssh のコマンドが plink/putty 系か(git の variant auto 判定と同じく、プログラム名で見る)。
// 先頭の語(プログラム)の、拡張子を除いた名前で判断する。
function looksLikePutty(command: string): boolean {
  const prog = command.trim().split(/\s+/)[0] ?? "";
  const name = path
    .basename(prog)
    .toLowerCase()
    .replace(/\.exe$/, "");
  return name.includes("plink") || name.includes("putty");
}

// configGet は dir で実効の設定 key の値(include 込み)を返す。未設定は undefined。末尾の改行だけ落とす。
async function configGet(dir: fspath.Abs, key: string, signal?: AbortSignal): Promise<string | undefined> {
  const r = await execGit({}, ["-C", dir.toString(), "config", "--get", key], signal);
  if (r.code === 1) return undefined;
  if (r.code !== 0) throw new ConflictError(`git の設定を読めません: ${trimSpace(r.stderr)}`);
  return r.stdout.endsWith("\n") ? r.stdout.slice(0, -1) : r.stdout;
}

// guardedPaths/projectPaths は、domain/sandbox の「塞ぐエントリ」を実体の commonDir/worktree に当てて返す。
// Bash のサンドボックスと同じ一覧を使い、ずれないようにする。
function guardedPaths(commonReal: string): string[] {
  return sandbox.guarded(fspath.newAbs(commonReal)).map((p) => p.toString());
}
function projectPaths(worktreeReal: string): string[] {
  return sandbox.project(fspath.newAbs(worktreeReal)).map((p) => p.toString());
}

// worktreePointers は、共通の置き場の下の各 worktree の指し先(commondir/gitdir/config.worktree)を実体で返す。
// 書き換えると、サンドボックスの外で走る git に別の置き場や設定を読ませられるので塞ぐ。worktree を作る・消す命令では使わない。
async function worktreePointers(commonReal: string): Promise<string[]> {
  const base = path.join(commonReal, "worktrees");
  let names: string[];
  try {
    names = await readdir(base);
  } catch {
    return [];
  }
  return names.flatMap((n) => sandbox.pointers(fspath.newAbs(path.join(base, n))).map((p) => p.toString()));
}

// configEntries は、その worktree で実効の設定(include/includeIf 込み)から prefix. で始まる [キー, 値] を返す。
// -z で NUL 区切りにして、名前や値に改行や特殊文字が入っても安全に読む。1 件も無ければ空、読めなければ ConflictError。
async function configEntries(dir: fspath.Abs, prefix: string, signal?: AbortSignal): Promise<[string, string][]> {
  const r = await execGit({}, ["-C", dir.toString(), "config", "--get-regexp", "-z", `^${prefix}\\.`], signal);
  if (r.code === 1) return [];
  if (r.code !== 0) throw new ConflictError(`git の設定を読めません: ${trimSpace(r.stderr)}`);
  const out: [string, string][] = [];
  for (const rec of r.stdout.split("\0")) {
    if (rec === "") continue;
    const nl = rec.indexOf("\n");
    out.push(nl < 0 ? [rec, ""] : [rec.slice(0, nl), rec.slice(nl + 1)]);
  }
  return out;
}

// hooksOff は、エージェントの worktree で流す switch などで、エージェントが書き換えられるフックを動かさないための設定。
// core.hooksPath が worktree の中(husky の .husky など)を指すと、アプリの git がそのフックをサンドボックスの外で動かす。
// 包みは書く先を絞るだけで通信・読み取り・ssh は通すので足りない。hooksPath を無効な置き場に向け、設定のフックも止める。
async function hooksOff(dir: fspath.Abs, signal?: AbortSignal): Promise<[string, string][]> {
  const names = new Set(["reference-transaction", "post-checkout", "pre-auto-gc", "post-rewrite"]);
  for (const [key] of await configEntries(dir, "hook", signal)) {
    const m = /^hook\.(.+)\.[^.]+$/s.exec(key);
    if (m?.[1] !== undefined) names.add(m[1]);
  }
  // hooksPath は Windows でもドライブ直下の無い置き場になり、エージェントは書けない(CI で確かめる)。
  return [
    ["core.hooksPath", "/dev/null"],
    ...[...names].map((n) => [`hook.${n}.enabled`, "false"] as [string, string]),
  ];
}

// agentWritableHits は、設定の値に出てくるパスのうち、エージェントの書ける場所を指す最初のものを返す関数を作る。
// 書ける場所は、各 place(全タスクの worktree・キャッシュ・一時フォルダ)の実パスと字面(hostplace と同じく両方で見る)と、
// 本体の .git のうち塞いだもの(HEAD/index/hooks/config/config.worktree/modules)でない所(例: .git/info の下)。
// 値の全体とコマンド中のパスを、実パスと字面の両方で見る。places が空なら常に undefined(配線前・テスト)。
function agentWritableHits(commonReal: string, places: readonly string[]): (value: string) => string | undefined {
  if (places.length === 0) return () => undefined;
  const guarded = guardedPaths(commonReal).map(realOf);
  const commonR = realOf(commonReal);
  const writable = [...places.map(realOf), ...places.map((p) => path.resolve(p))];
  const agentWritable = (x: string): boolean =>
    writable.some((w) => within(x, w)) || (within(x, commonR) && !guarded.some((g) => within(x, g)));
  return (value) => commandPaths(value).find((p) => [path.resolve(p), realOf(p)].some((x) => agentWritable(x)));
}

function refuseConfig(key: string, p: string): never {
  throw new ConflictError(
    `git の設定 ${key} が、エージェントの書ける場所のファイルを使っているため、tsumugi から git を流せません: ${p}`,
  );
}

// refuseAgentWritableNetworkConfig は、通信する git(fetch・ls-remote)の前に、外で動くコマンドの設定が
// エージェントの書ける場所を指していれば、名前を出して断る(通信に要るので止められない。止める代わりに断る。item f/h)。
// 対象は core.sshCommand・credential.*.helper・core.askPass(hostplace の readSettings と同じ考え方)。places が空なら何もしない。
async function refuseAgentWritableNetworkConfig(
  dir: fspath.Abs,
  commonReal: string,
  places: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const hit = agentWritableHits(commonReal, places);
  for (const [key, val] of await configEntries(dir, "core", signal)) {
    if (key === "core.sshcommand") {
      const p = hit(val);
      if (p !== undefined) refuseConfig("core.sshCommand", p);
    }
    if (key === "core.askpass") {
      const p = hit(val);
      if (p !== undefined) refuseConfig("core.askPass", p);
    }
  }
  for (const [key, val] of await configEntries(dir, "credential", signal)) {
    if (key.endsWith(".helper")) {
      const p = hit(val);
      if (p !== undefined) refuseConfig(key, p);
    }
  }
}

// agentWritableConfigOff は、本体側で流す git(展開の checkout・branch -D・worktree add・index の確定・post-checkout)で、
// エージェントの書ける場所を指す core.hooksPath / hook.*.command / filter.*.clean|smudge|process /
// core.alternateRefsCommand だけ止める設定を返す。通信の設定(core.sshCommand・credential.*.helper・core.askPass)は
// ここでは断らない(通信しない git は流してよい。断るのは refuseAgentWritableNetworkConfig で通信する git だけ。item f)。
// 指す先の判定は agentWritableHits(hostplace.commandPaths を使う。写しを作らない)。
// 利用者の普段のフックと標準 LFS(PATH のコマンドや書けない場所)はそのまま動かす。places が空なら何もしない(配線前・テスト)。
async function agentWritableConfigOff(
  dir: fspath.Abs,
  commonReal: string,
  places: readonly string[],
  signal?: AbortSignal,
): Promise<[string, string][]> {
  if (places.length === 0) return [];
  const hit = agentWritableHits(commonReal, places);
  const pairs: [string, string][] = [];
  for (const [key, val] of await configEntries(dir, "core", signal)) {
    if (key === "core.hookspath" && hit(expandHome(val)) !== undefined) pairs.push(["core.hooksPath", "/dev/null"]);
    // alternateRefsCommand は本体で流す git が alternate の ref を数えるときに動く。書ける場所を指せば空にして止める(item h)。
    if (key === "core.alternaterefscommand" && hit(val) !== undefined) pairs.push(["core.alternateRefsCommand", ""]);
  }
  for (const [key, val] of await configEntries(dir, "hook", signal)) {
    const m = /^hook\.(.+)\.command$/s.exec(key);
    if (m?.[1] !== undefined && hit(val) !== undefined) pairs.push([`hook.${m[1]}.enabled`, "false"]);
  }
  const byName = new Map<string, Map<string, string>>();
  for (const [key, val] of await configEntries(dir, "filter", signal)) {
    const m = /^filter\.(.+)\.(clean|smudge|process)$/s.exec(key);
    if (!m?.[1] || !m[2]) continue;
    let v = byName.get(m[1]);
    if (v === undefined) {
      v = new Map();
      byName.set(m[1], v);
    }
    v.set(m[2], val);
  }
  for (const [name, v] of byName) {
    // clean/smudge/process のどれかが書ける場所を指せば、その向きを空にして required=false にする
    // (required のまま空にすると失敗する)。clean は index の確定で動かすので、書ける場所のものはここで止める。
    let off = false;
    for (const d of ["clean", "smudge", "process"] as const) {
      const cmd = v.get(d);
      if (cmd !== undefined && hit(cmd) !== undefined) {
        pairs.push([`filter.${name}.${d}`, ""]);
        off = true;
      }
    }
    if (off) pairs.push([`filter.${name}.required`, "false"]);
  }
  return pairs;
}

function within(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir + path.sep);
}

// 標準の git-lfs の値(git lfs install が書くもの)。これと完全に一致し、lfs.extension.* が無いときだけ LFS を残す。
const lfsStdClean = new Set(["git-lfs clean -- %f", "git-lfs clean %f"]);
const lfsStdSmudge = new Set(["git-lfs smudge -- %f", "git-lfs smudge %f"]);
const lfsStdProcess = new Set(["git-lfs filter-process", "git-lfs filter-process --skip"]);

// filtersOff は、status で独自の filter(clean/process)を動かさないための設定。
// 独自の変換 filter の命令は worktree の中のスクリプトを指しうるので(中身はエージェントが書き換えられる)、
// 変更の有無を見るだけの status では動かさない。clean/process を空にし、required は値を見ずいつも false にする
// (required のまま空にすると status が失敗する。もとが未設定でも、空にした clean を required と誤読しないよう false を明示)。
// smudge は status に関わらないので触らない(展開で LFS に要る)。
// 標準の git-lfs(名前が lfs、値が標準どおり、lfs.extension.* が無い)はそのまま動かす。
// 設定の列挙に失敗したら投げ、呼び出し元が status を流さずエラーにする。
async function filtersOff(dir: fspath.Abs, signal?: AbortSignal): Promise<[string, string][]> {
  const byName = new Map<string, Map<string, string>>();
  for (const [key, val] of await configEntries(dir, "filter", signal)) {
    const m = /^filter\.(.+)\.(clean|smudge|process|required)$/s.exec(key);
    if (!m?.[1] || !m[2]) continue;
    let v = byName.get(m[1]);
    if (v === undefined) {
      v = new Map();
      byName.set(m[1], v);
    }
    v.set(m[2], val);
  }
  const hasLfsExtension = (await configEntries(dir, "lfs.extension", signal)).length > 0;
  const pairs: [string, string][] = [];
  for (const [name, v] of byName) {
    if (!hasLfsExtension && isStandardLfs(name, v)) continue;
    if (!v.has("clean") && !v.has("process")) continue;
    if (v.has("clean")) pairs.push([`filter.${name}.clean`, ""]);
    if (v.has("process")) pairs.push([`filter.${name}.process`, ""]);
    pairs.push([`filter.${name}.required`, "false"]);
  }
  return pairs;
}

// isStandardLfs は、filter が標準の git-lfs(名前 lfs、設定された clean/smudge/process が標準の値)かを返す。
function isStandardLfs(name: string, v: Map<string, string>): boolean {
  if (name !== "lfs") return false;
  const clean = v.get("clean");
  const proc = v.get("process");
  const smudge = v.get("smudge");
  if (clean !== undefined && !lfsStdClean.has(clean)) return false;
  if (proc !== undefined && !lfsStdProcess.has(proc)) return false;
  if (smudge !== undefined && !lfsStdSmudge.has(smudge)) return false;
  // 止める対象(clean/process)が標準の値であること
  return clean !== undefined || proc !== undefined;
}

function trimPrefix(s: string, prefix: string): string {
  return s.startsWith(prefix) ? s.slice(prefix.length) : s;
}

// symrefBranch は ls-remote --symref HEAD の出力から、HEAD の指すブランチ名を取る。参照の名前を完全な一致で選ぶ。
// 出力は "ref: refs/heads/<name>\tHEAD" の行(detached なら無い)。無ければ undefined。
function symrefBranch(out: string): string | undefined {
  const head = "refs/heads/";
  for (const line of out.split("\n")) {
    if (!line.startsWith("ref: ")) continue;
    const [ref = "", got] = trimSpace(line.slice("ref: ".length)).split("\t");
    if (got === "HEAD" && ref.startsWith(head)) return ref.slice(head.length);
  }
  return undefined;
}

// plainMessages は、git の文だけを英語にする環境変数。標準エラーから、書けなかった理由を見分けるため。
// filter の文字の扱いは変えない。LC_ALL はほかの LC_* より強いので、あれば空にして、値をほかの LC_* に移す。
function plainMessages(): Record<string, string> {
  const all = process.env["LC_ALL"] ?? "";
  if (all === "") return { LC_MESSAGES: "C" };
  const rest = ["LC_CTYPE", "LC_COLLATE", "LC_TIME", "LC_NUMERIC", "LC_MONETARY"].map((k) => [k, all] as const);
  return { LC_ALL: "", ...Object.fromEntries(rest), LC_MESSAGES: "C" };
}

// readStore は、展開に使った置き場の中を読む git を流して、標準出力を latin1 で返す(cat-file --batch を長さで切り分けるため)。
async function readStore(
  store: string,
  args: readonly string[],
  stdin: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  const r = await proc.run("git", [`--git-dir=${store}`, ...args], {
    env: noReplace,
    signal,
    ...(stdin === undefined ? {} : { stdin }),
    decode: (b) => b.toString("latin1"),
  });
  if (r.code !== 0) throw new ExitError(`git ${args.join(" ")}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`, r.code);
  return r.stdout;
}

// requireWritten は、展開で全部のファイルが書けたことを確かめる。書けないファイルがあっても、checkout は終了コード 0 で終わる。
// 途中まで書けたファイルは一覧に出ないので、checkout の標準エラー(stderr)で見分ける。filter も標準エラーに書くので、git の文だけを見る。
async function requireWritten(worktree: fspath.Abs, stderr: string, signal?: AbortSignal): Promise<void> {
  const args = ["--no-optional-locks", "-C", worktree.toString(), "ls-files", "--deleted", "-z"];
  const listed = await runEnv(configEnv([["core.fsmonitor", ""]]), args, signal);
  const missing = listed.split("\0").filter((f) => f !== "");
  const partly = [...stderr.matchAll(/^error: unable to write file (.+)$/gm)].map((m) => m[1] ?? "");
  if (missing.length === 0 && partly.length === 0) return;
  console.error("worktree に書けなかったファイルがあります", { worktree: worktree.toString(), missing, stderr });
  const lost = basestore.noSpace(stderr);
  if (lost !== undefined) throw lost;
  const files = partly.length > 0 ? partly : missing;
  const names = files.slice(0, 3).map((f) => quote(f));
  const more = files.length > names.length ? ` ほか ${files.length - names.length} 件` : "";
  // git は、途中で書けなくなった理由を出さない。ほとんどは空き容量の不足なので、そう気づけるようにする
  const hint = partly.length > 0 ? "。空き容量が足りないおそれがあります。空きを増やしてから、やり直してください" : "";
  throw new ConflictError(`worktree に書けなかったファイルがあります: ${names.join("、")}${more}${hint}`);
}

// showRef は ref があるかを返す。無ければ(終了コード 1)false、それ以外の失敗は投げる。
async function showRef(repoDir: fspath.Abs, ref: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await run(["-C", repoDir.toString(), "show-ref", "--verify", "--quiet", ref], signal);
    return true;
  } catch (e) {
    if (exitCode(e) === 1) return false;
    throw e;
  }
}

// uncommittedFiles は worktree の未コミットの変更を、git status --porcelain の行で返す。
// エージェントの git add や commit とぶつからないよう、index のロックを取らせない(取ると index の更新時刻を書き直す)。
// サブモジュールの中の変更は見ない(指すコミットの変更は出す)。worktree の .gitmodules に上書きされないよう、設定ではなく引数で渡す。
// 変更の有無を見るだけの status で、エージェントが書き換えられるスクリプトを動かさない:
//   - core.fsmonitor にスクリプトを指すと status が動かすので空にする。
//   - 独自の変換 filter の clean/process も動かすので、filtersOff で空にする(標準の git-lfs は残す)。
// refs/replace も無効にする(HEAD と違う中身を「変更なし」に見せない)。
// これらは包みの外で任意コードを動かす道で、包み(書く先を絞るだけ)では止まらない。設定の列挙に失敗したら status を流さず投げる。
export async function uncommittedFiles(worktree: fspath.Abs, signal?: AbortSignal): Promise<string[]> {
  const pairs: [string, string][] = [["core.fsmonitor", ""], ...(await filtersOff(worktree, signal))];
  const status = await runEnv(
    { ...noReplace, ...configEnv(pairs) },
    ["--no-optional-locks", "-C", worktree.toString(), "status", "--porcelain", "--ignore-submodules=dirty"],
    signal,
  );
  return status.split("\n").filter((line) => line !== "");
}

// filledSubmodules は、サブモジュールのうちフォルダに中身のあるもののパスを返す。取っていないものは空のフォルダになる。
// 命令を動かされないよう、worktree の index の一覧だけを git で読み、サブモジュールの中では git を流さない。
// ls-files も core.fsmonitor のスクリプトを動かすので、uncommittedFiles と同じく空にして止める(包みの外で任意コードを動かす道)。
// .git の有無では見ない(エージェントが .git を消すと、ファイルが残っていても無いように見える)。
async function filledSubmodules(worktree: fspath.Abs, signal?: AbortSignal): Promise<string[]> {
  const out = await runEnv(
    configEnv([["core.fsmonitor", ""]]),
    ["-C", worktree.toString(), "ls-files", "--stage", "-z"],
    signal,
  );
  const filled: string[] = [];
  for (const entry of out.split("\0")) {
    // <モード> <オブジェクト> <段>\t<パス>。160000 はサブモジュール
    if (!entry.startsWith("160000 ")) continue;
    const name = entry.slice(entry.indexOf("\t") + 1);
    // ぶつかっている途中は、同じパスが段ごとに並ぶ
    if (!filled.includes(name) && (await hasEntries(path.join(worktree.toString(), name)))) filled.push(name);
    if (signal?.aborted) throw signal.reason;
  }
  return filled;
}

// hasEntries は dir に中身があるかを返す。無いときとフォルダでないときは false。読めないときは、中身があるものとする。
async function hasEntries(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0;
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

// countUnpushed は rev のコミットのうち、origin のどこにも無いものを数える。
function countUnpushed(dir: fspath.Abs, rev: string, signal?: AbortSignal): Promise<number> {
  return revListCount(dir, [rev, "--not", `--remotes=${remote}`], signal);
}

// revListCount は revs が指すコミットを数える。
export async function revListCount(dir: fspath.Abs, revs: readonly string[], signal?: AbortSignal): Promise<number> {
  const count = await run(["-C", dir.toString(), "rev-list", "--count", ...revs], signal);
  const s = trimSpace(count);
  // 符号と数字だけを受け付ける
  if (!/^[+-]?[0-9]+$/.test(s)) {
    throw new Error(
      `git rev-list --count: unexpected output ${quote(count)}: strconv.Atoi: parsing ${quote(s)}: invalid syntax`,
    );
  }
  return Number.parseInt(s, 10);
}

// localBranchExists はローカルにブランチがあるかを返す(origin は見ない)。
function localBranchExists(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<boolean> {
  return showRef(repoDir, `refs/heads/${b.toString()}`, signal);
}
