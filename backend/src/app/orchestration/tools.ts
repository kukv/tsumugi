// エージェントに渡す道具 ws_msg・ws_ls・ws_spawn・ws_add・ws_branch・ws_spec・ws_approve・ws_close・ws_reopen。
// 道具はアプリの中の関数で、呼び出し元は閉包に持つ。
// 名前・説明・入力の形と、返す文と失敗の扱いは、前の版から引き継いだもの(返す文は tools.test.ts が確かめる)。
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { errorText, ValidationError } from "../../domain/errors";
import type { ToolResult, ToolSpec } from "../session/cli";
import { isQueued } from "../session/errors";
import type { Deleted, DeleteRefInput, FetchInput, Pushed, PushInput } from "../task/publish";
import type { Added } from "./service";

// Member は ws_ls に載せるエージェント 1 体と、その今の状態。
export type Member = {
  readonly agent: agent.Agent;
  readonly status: agent.Status;
};

// SpawnInput は ws_spawn の入力。
export type SpawnInput = {
  readonly repo: string;
  // 画面に出す表示名。
  readonly title: agent.Title;
  // undefined は「渡していない」。
  readonly branch: branch.Name | undefined;
  readonly instruction: string;
};

// AddInput は ws_add の入力。
export type AddInput = {
  readonly repo: string;
  // undefined は「渡していない」。
  readonly base: branch.Name | undefined;
};

// WsHandlers は ws_* の道具のユースケース。段階 5 で orchestration のサービスが満たす。
// caller は道具を呼んだエージェント(そのセッションを起動したエージェント)。役割は caller から app が引く。
export interface WsHandlers {
  // message は caller から to にメッセージを届ける。記録して溜めただけなら QueuedError(か、それを cause に持つエラー)を投げる。
  message(caller: agent.ID, to: agent.Name, text: string, signal?: AbortSignal): Promise<void>;
  // list は caller のタスクのエージェント(リードは含めない)と、それぞれの今の状態を返す。
  list(caller: agent.ID, signal?: AbortSignal): Promise<Member[]>;
  // spawn はリード caller の依頼でエージェントを増やし、作ったエージェントを返す。
  // review は caller のセッションが spec の承認を求める(ws_approve を持つ)か。真なら作るエージェントを承認待ちにする。
  spawn(caller: agent.ID, input: SpawnInput, review: boolean, signal?: AbortSignal): Promise<agent.Agent>;
  // add はリード caller の依頼でタスクにリポを足し、足した(か、もうあった)チェックアウトを返す。
  add(caller: agent.ID, input: AddInput, signal?: AbortSignal): Promise<Added>;
  // branch はブランチを切り、切ったブランチの名前を返す。
  // エージェントは worktree を渡さず(undefined)、自分の worktree に切る。リードは必ず切る worktree の名前を渡す。
  branch(
    caller: agent.ID,
    name: branch.Name,
    worktree: agent.Name | undefined,
    signal?: AbortSignal,
  ): Promise<branch.Name>;
  // push は caller の持ち場のブランチかタグを origin に送る。リードは必ず worktree の名前を渡す。
  push(caller: agent.ID, input: PushInput, signal?: AbortSignal): Promise<Pushed>;
  // fetch は caller の持ち場のリポで、リモートから取得する。リードは必ず worktree の名前を渡す。
  fetch(caller: agent.ID, input: FetchInput, signal?: AbortSignal): Promise<void>;
  // deleteRef はリード caller の依頼で、手元のブランチかタグを消す。
  deleteRef(caller: agent.ID, input: DeleteRefInput, signal?: AbortSignal): Promise<Deleted>;
  // submitSpec はエージェント caller の spec をリードに届ける。溜めただけなら QueuedError(か、それを cause に持つエラー)を投げる。
  submitSpec(caller: agent.ID, text: string, signal?: AbortSignal): Promise<void>;
  // approve はリード caller の依頼で名前のエージェントの spec を承認し、承認したかと知らせを届けたかを返す。
  approve(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<Approved>;
  // close はリード caller の依頼でエージェントを閉じる。閉じたら true、もう閉じていれば false。
  close(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean>;
  // reopen はリード caller の依頼で閉じたエージェントを開き直す。開き直したら true、閉じていなければ false。
  reopen(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean>;
}

// Approved は approve の結果。approved はこの呼び出しで承認したか(もう承認済みなら偽)。
// notified はエージェントに承認の知らせを届けた(か、次の起動で届くよう溜めた)か。approved が偽なら偽。
export type Approved = {
  readonly approved: boolean;
  readonly notified: boolean;
};

// queuedNote は、ws_msg と ws_spec が溜まっただけ(QueuedError)のときに返す文。受け付けたので送り直させない。
const queuedNote =
  "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。";

// membersText は ws_ls の結果と、ソロから移したときの引き継ぎに載せる一覧の文。
// 1 体 1 行で、エージェントがいなければそう書く。閉じたエージェントの状態は closed。
export function membersText(ms: readonly Member[]): string {
  if (ms.length === 0) {
    return "エージェントはいません";
  }
  return ms
    .map((m) => {
      const br = m.agent.branch === undefined ? "ブランチなし" : `ブランチ ${m.agent.branch.toString()}`;
      const title = m.agent.title === undefined ? "" : `表示名「${m.agent.title.toString()}」、`;
      return `${m.agent.name.toString()}: ${title}リポ ${m.agent.repo.toString()}、${br}、状態 ${m.agent.closed ? "closed" : m.status}`;
    })
    .join("\n");
}

// addedText は ws_add の結果の文。
export function addedText(a: Added): string {
  const c = a.checkout;
  const name = c.name.toString();
  const about = `（${c.repo.toString()}、デフォルトブランチ ${c.base.toString()}）`;
  const head = a.added ? `${name} を足しました${about}。` : `${name} はもうこのタスクにあります${about}。`;
  return `${head}worktree は ${c.worktree.toString()} にあります。`;
}

function ok(text: string): ToolResult {
  return { text, isError: false };
}

// failure は理由をリードやエージェントに見せる、道具のエラーにする。
function failure(e: unknown): ToolResult {
  return { text: errorText(e), isError: true };
}

// guarded は処理が投げたものを道具のエラーにする。
function guarded(
  fn: (args: Readonly<Record<string, string>>, signal?: AbortSignal) => Promise<ToolResult>,
): ToolSpec["handle"] {
  return async (args, signal) => {
    try {
      return await fn(args, signal);
    } catch (e) {
      return failure(e);
    }
  };
}

// wsTools は役割 role のセッションに渡す道具を返す。ws_spawn と ws_add と ws_close と ws_reopen はリードだけに出す。
// ws_branch は両方に出すが、リードのものは切る worktree の名前も受ける。
// review(ワークスペースが spec の承認を求める)なら、エージェントに ws_spec、リードに ws_approve を足す。
// 道具の処理には、閉包に持った caller(このセッションを起動したエージェント)を渡す。CLI から届く値で呼び出し元を決めない。
// ws_spawn は review も渡し、作るエージェントの承認の状態を、このセッションが ws_approve を持つかにそろえる。
// hostGit(サンドボックスの中から鍵を使えず、アプリが代わりに送る)なら、両方に ws_push と ws_fetch を、リードに ws_delete_ref を足す。
export function wsTools(
  role: agent.Role,
  caller: agent.ID,
  h: WsHandlers,
  review: boolean,
  hostGit = false,
): ToolSpec[] {
  const tools: ToolSpec[] = [
    {
      name: "ws_msg",
      description:
        "同じタスクの相手にメッセージを送る。宛先は lead かエージェント名。アプリが受け付けた時点で返り、相手が読むのは待たない。返事は相手からのメッセージとして後で届く。",
      input: {
        to: { description: "宛先。lead か、同じタスクのエージェント名", optional: false },
        text: { description: "送る本文", optional: false },
      },
      handle: guarded(async (args, signal) => {
        const raw = args["to"] ?? "";
        const to = agent.newName(raw);
        try {
          await h.message(caller, to, args["text"] ?? "", signal);
        } catch (e) {
          // 業務上の分岐: 宛先の記録と溜め置きには入ったので、受け付けたと答える
          if (isQueued(e)) {
            console.warn("ws_msg の宛先を起動できず、溜めました", {
              caller: caller.toString(),
              to: to.toString(),
              err: errorText(e),
            });
            return ok(queuedNote);
          }
          throw e;
        }
        return ok(`${raw} に送りました`);
      }),
    },
    {
      name: "ws_ls",
      description:
        "同じタスクのエージェント(リードは含めない)の名前、表示名、リポ、ブランチ、状態を一覧する。状態が closed のものは閉じたエージェント。",
      input: {},
      handle: guarded(async (_args, signal) => ok(membersText(await h.list(caller, signal)))),
    },
  ];
  if (role === "lead") {
    tools.push({
      name: "ws_spawn",
      description:
        "リポにエージェントを 1 体作り、最初の指示を渡す。worktree とブランチを作ってエージェントを起動し、最初の指示を渡すまで待ってから、新しいエージェントの名前を返す(エージェントの返事は待たない)。呼ぶたびに新しいエージェントを作る(同じリポでも 2 体目になる)ので、作ったエージェントへの続きの指示は ws_msg で送り、ws_spawn で作り直さない。",
      input: {
        repo: {
          description: "作業するリポ。タスクにまだ無ければ先に足す(ws_add と同じ)。リポの名前か本体の絶対パス",
          optional: false,
        },
        title: {
          description:
            "画面に出すエージェントの表示名。利用者が一覧で見分けられるよう、このエージェントの作業の内容を日本語で短く書く(20 文字くらいまで。例: 通知の文言を修正)。リポの名前や番号だけにしない。ws_msg の宛先には使えない",
          optional: false,
        },
        branch: {
          description:
            "ブランチ名。このタスクで最初に ws_spawn するときは必ず渡す。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う。タスクの全リポで同じ名前を使うので、2 回目からは省ける",
          optional: true,
        },
        instruction: { description: "エージェントに渡す最初の指示", optional: false },
      },
      handle: guarded(async (args, signal) => {
        // 空は「渡していない」
        const raw = args["branch"] ?? "";
        const br = raw === "" ? undefined : branch.newName(raw);
        const input: SpawnInput = {
          repo: args["repo"] ?? "",
          title: agent.newTitle(args["title"] ?? ""),
          branch: br,
          instruction: args["instruction"] ?? "",
        };
        const a = await h.spawn(caller, input, review, signal);
        return ok(a.name.toString());
      }),
    });
    tools.push({
      name: "ws_add",
      description:
        "タスクにリポを足す。fetch して、ブランチなしの worktree `<タスクのディレクトリ>/<名前>` を作り、名前を返す。もうタスクにあれば何もせず今の名前を返す。調べるためにリポを読むときも、本体の checkout ではなく、足した worktree を読む",
      input: {
        repo: { description: "リポジトリの置き場所の下で見つかったリポの名前か、本体の絶対パス", optional: false },
        base: { description: "デフォルトブランチが分からないと言われたときだけ渡す", optional: true },
      },
      handle: guarded(async (args, signal) => {
        // 空は「渡していない」
        const raw = args["base"] ?? "";
        const base = raw === "" ? undefined : branch.newName(raw);
        return ok(addedText(await h.add(caller, { repo: args["repo"] ?? "", base }, signal)));
      }),
    });
    tools.push({
      name: "ws_branch",
      description:
        "リードの worktree(どのエージェントにも渡していないチェックアウト)にブランチを切り、そこへ移る。その worktree でコードを変える前に 1 回だけ呼ぶ。調べるだけなら呼ばない。未コミットの変更は残る。ブランチがもうあれば使えない。ブランチを切った worktree はエージェントに渡さない",
      input: {
        name: {
          description:
            "ブランチ名。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う。タスクのブランチ名が決まっていれば、その名前を渡す",
          optional: false,
        },
        worktree: {
          description: "ブランチを切る worktree の名前(タスクのディレクトリの下のフォルダ名)",
          optional: false,
        },
      },
      handle: guarded(async (args, signal) => {
        const name = branch.newName(args["name"] ?? "");
        const worktree = agent.newName(args["worktree"] ?? "");
        const cut = await h.branch(caller, name, worktree, signal);
        return ok(`ブランチ ${cut.toString()} を切りました。このブランチで作業してください`);
      }),
    });
  }
  if (role === "lead") {
    tools.push({
      name: "ws_close",
      description:
        "作業が終わったエージェントを閉じる。プロセスを止め(裏で動かしているコマンドも止まる)、エージェントの上限の枠を 1 つ空ける。worktree、ブランチ、会話は残り、ws_reopen で続きから使える。作業中か利用者の返事待ちのエージェントは閉じられない",
      input: { name: { description: "閉じるエージェントの名前", optional: false } },
      handle: guarded(async (args, signal) => {
        const raw = args["name"] ?? "";
        const closed = await h.close(caller, agent.newName(raw), signal);
        return ok(
          closed ? `${raw} を閉じました。続きを頼むときは ws_reopen で開き直します` : `${raw} はもう閉じています`,
        );
      }),
    });
    tools.push({
      name: "ws_reopen",
      description:
        "閉じたエージェントを開き直す。同じ worktree とブランチで、会話の続きから使える。開き直しただけでは動かないので、続けて ws_msg で指示を送る。エージェントが上限までいれば使えない",
      input: { name: { description: "開き直すエージェントの名前", optional: false } },
      handle: guarded(async (args, signal) => {
        const raw = args["name"] ?? "";
        const reopened = await h.reopen(caller, agent.newName(raw), signal);
        return ok(reopened ? `${raw} を開き直しました。ws_msg で指示を送ってください` : `${raw} は閉じていません`);
      }),
    });
  }
  if (review && role === "lead") {
    tools.push({
      name: "ws_approve",
      description: "エージェントの spec を承認し、実装に入らせる。要件に関わる点があれば、通す前に利用者に確かめる",
      input: {
        name: { description: "承認するエージェントの名前", optional: false },
      },
      handle: guarded(async (args, signal) => {
        const raw = args["name"] ?? "";
        const r = await h.approve(caller, agent.newName(raw), signal);
        if (!r.approved) return ok(`${raw} の spec はもう承認済みです`);
        if (!r.notified) {
          return ok(
            `${raw} の spec を承認しましたが、知らせを届けられませんでした。ws_msg で承認したことを伝えてください`,
          );
        }
        return ok(`${raw} の spec を承認しました`);
      }),
    });
  }
  if (role === "agent") {
    tools.push({
      name: "ws_branch",
      description:
        "担当の worktree にブランチを切り、そこへ移る。コードを変える前に 1 回だけ呼ぶ。調べるだけなら呼ばない。未コミットの変更は残る。ブランチがもうあれば使えない",
      input: {
        name: {
          description:
            "ブランチ名。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う",
          optional: false,
        },
      },
      handle: guarded(async (args, signal) => {
        const cut = await h.branch(caller, branch.newName(args["name"] ?? ""), undefined, signal);
        return ok(`ブランチ ${cut.toString()} を切りました。このブランチで作業してください`);
      }),
    });
  }
  if (review && role === "agent") {
    tools.push({
      name: "ws_spec",
      description:
        "実装に入る前に spec をリードに送り、承認を求める。承認されるまで編集とコミットはできない。範囲が広がったら送り直す",
      input: {
        text: {
          description: "spec の本文。目的、変えるもの、変えないもの、ほかのリポとの約束、確かめ方、迷っている点を書く",
          optional: false,
        },
      },
      handle: guarded(async (args, signal) => {
        try {
          await h.submitSpec(caller, args["text"] ?? "", signal);
        } catch (e) {
          // 業務上の分岐: リードへの記録と溜め置きには入ったので、受け付けたと答える
          if (isQueued(e)) {
            console.warn("ws_spec の宛先を起動できず、溜めました", {
              caller: caller.toString(),
              err: errorText(e),
            });
            return ok(queuedNote);
          }
          throw e;
        }
        return ok("spec をリードに送りました。承認を待ってください");
      }),
    });
  }
  if (hostGit) tools.push(...remoteTools(role, caller, h));
  return tools;
}

// remoteTools は ws_push と ws_fetch と、リードだけの ws_delete_ref。リードのものは、どの worktree かも受ける。
function remoteTools(role: agent.Role, caller: agent.ID, h: WsHandlers): ToolSpec[] {
  const lead = role === "lead";
  const worktree: ToolSpec["input"] = lead
    ? { worktree: { description: "リードの worktree の名前(タスクのディレクトリの下のフォルダ名)", optional: false } }
    : {};
  const place = (args: Readonly<Record<string, string>>) => (lead ? agent.newName(args["worktree"] ?? "") : undefined);
  return [
    {
      name: "ws_push",
      description:
        "コミット済みのブランチかタグを origin に送る(git push の代わり)。何も渡さなければ担当のブランチを送る。デフォルトブランチと、ほかのエージェントのブランチには送れない。PR は、送ったあとに gh pr create --head <ブランチ> で作る",
      input: {
        ...worktree,
        branch: { description: "送るブランチ。省くと担当のブランチ", optional: true },
        tag: { description: "送るタグ。branch とは一緒に渡せない", optional: true },
        force: {
          description:
            "rebase や amend のあとに、origin の担当のブランチを上書きするときだけ lease を渡す。最後に見たときから origin が変わっていれば断る",
          optional: true,
        },
        hooks: {
          description: "リポの pre-push フックを流すよう言われ、流して通ったあとだけ passed を渡す",
          optional: true,
        },
      },
      handle: guarded(async (args, signal) => {
        const input: PushInput = {
          worktree: place(args),
          branch: optionalRef(args["branch"]),
          tag: optionalRef(args["tag"]),
          force: flag("force", args["force"], "lease"),
          hooksPassed: flag("hooks", args["hooks"], "passed"),
        };
        return ok(pushedText(await h.push(caller, input, signal)));
      }),
    },
    {
      name: "ws_fetch",
      description:
        "リモートから取得し、消えたブランチの参照を消す(git fetch --prune の代わり)。作業中のブランチは変えない。取り込むときは、このあとに git merge か git rebase をする",
      input: { ...worktree, remote: { description: "リモートの名前。省くと origin", optional: true } },
      handle: guarded(async (args, signal) => {
        const remote = (args["remote"] ?? "") === "" ? "origin" : (args["remote"] ?? "");
        await h.fetch(caller, { worktree: place(args), remote }, signal);
        return ok(`${remote} から取得しました`);
      }),
    },
    ...(lead ? [deleteRefTool(worktree, caller, h)] : []),
  ];
}

// optionalRef は省けるブランチかタグの名前。空は「渡していない」。
function optionalRef(raw: string | undefined): branch.Name | undefined {
  return raw === undefined || raw === "" ? undefined : branch.newName(raw);
}

// flag は、決まった 1 つの値だけを受ける入力。空は「渡していない」。
function flag(name: string, raw: string | undefined, want: string): boolean {
  if (raw === undefined || raw === "") return false;
  if (raw !== want) throw new ValidationError(`${name} に渡せるのは ${want} だけです`);
  return true;
}

// deleteRefTool は、リードのサンドボックスの中では消せない手元の参照を消す道具。
function deleteRefTool(worktree: ToolSpec["input"], caller: agent.ID, h: WsHandlers): ToolSpec {
  return {
    name: "ws_delete_ref",
    description:
      "手元のブランチかタグを消す(git branch -d と git tag -d の代わり)。GitHub の側は消さない。デフォルトブランチ、チェックアウト中のブランチ、エージェントの担当ブランチは消せない",
    input: {
      ...worktree,
      branch: { description: "消すブランチ。tag とは一緒に渡せない", optional: true },
      tag: { description: "消すタグ", optional: true },
      force: {
        description: "origin のブランチに取り込まれていないブランチを消すときだけ unmerged を渡す",
        optional: true,
      },
    },
    handle: guarded(async (args, signal) => {
      const input: DeleteRefInput = {
        worktree: agent.newName(args["worktree"] ?? ""),
        branch: optionalRef(args["branch"]),
        tag: optionalRef(args["tag"]),
        force: flag("force", args["force"], "unmerged"),
      };
      return ok(deletedText(await h.deleteRef(caller, input, signal)));
    }),
  };
}

// deletedText は ws_delete_ref の結果の文。
function deletedText(d: Deleted): string {
  const what = d.target.kind === "tag" ? "タグ" : "ブランチ";
  const only =
    d.onlyBase === undefined
      ? ""
      : `。origin に聞けなかったので、デフォルトブランチかどうかは、タスクの記録（${d.onlyBase.toString()}）だけで見ました`;
  return `手元の${what} ${d.target.name.toString()} を消しました（${d.sha}）${only}。戻すときは、次を流してください:\n${d.restore}`;
}

// pushedText は ws_push の結果の文。
export function pushedText(p: Pushed): string {
  const what = p.target.kind === "tag" ? "タグ" : "ブランチ";
  const head = `${what} ${p.target.name.toString()} を origin に送りました（${p.sha.slice(0, 12)}）`;
  if (p.skipped.length === 0) return head;
  return `${head}。次のファイルは、サンドボックスの都合で git add -A では入りません。コミットに要るなら git add -f <ファイル> で足してください: ${p.skipped.join("、")}`;
}
