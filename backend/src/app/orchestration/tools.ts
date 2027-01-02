// エージェントに渡す道具 ws_msg・ws_ls・ws_spawn・ws_add・ws_branch・ws_spec・ws_approve・ws_close・ws_reopen・ws_delete。
// 道具はアプリの中の関数で、呼び出し元は閉包に持つ。
// 名前・説明・入力の形と、返す文と失敗の扱いは、前の版から引き継いだもの(返す文は tools.test.ts が確かめる)。
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { errorText, ValidationError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import type * as task from "../../domain/task/task";
import * as work from "../../domain/work/work";
import type { Ask, ToolResult, ToolSpec } from "../session/cli";
import { isQueued } from "../session/errors";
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
  // 作業の種類。undefined は「渡していない」。
  readonly kind: work.Kind | undefined;
  // 利用者が指定した AI、モデル、エフォート。undefined は「渡していない」。
  readonly ai: model.AI | undefined;
  readonly model: model.ID | undefined;
  readonly effort: model.Effort | undefined;
};

// Spawned は spawn の結果。note は結果に添える、AI とモデルの決まり方の文。伝えることが無ければ undefined。
export type Spawned = {
  readonly agent: agent.Agent;
  readonly note: string | undefined;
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
  // どの AI も使用率が高ければ、ask で利用者に確かめてから作る。
  // review は caller のセッションが spec の承認を求める(ws_approve を持つ)か。真なら作るエージェントを承認待ちにする。
  spawn(caller: agent.ID, input: SpawnInput, review: boolean, ask: Ask, signal?: AbortSignal): Promise<Spawned>;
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
  // submitSpec はエージェント caller の spec をリードに届ける。溜めただけなら QueuedError(か、それを cause に持つエラー)を投げる。
  submitSpec(caller: agent.ID, text: string, signal?: AbortSignal): Promise<void>;
  // approve はリード caller の依頼で名前のエージェントの spec を承認し、承認したかと知らせを届けたかを返す。
  approve(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<Approved>;
  // close はリード caller の依頼でエージェントを閉じる。閉じたら true、もう閉じていれば false。
  close(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean>;
  // reopen はリード caller の依頼で閉じたエージェントを開き直す。開き直したら true、閉じていなければ false。
  reopen(caller: agent.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean>;
  // delete はリード caller の依頼で閉じたエージェントを消す。name が undefined なら、閉じたものを全部消す。
  // discard は変更ごと消す(名前を渡したときだけ)。
  delete(caller: agent.ID, name: agent.Name | undefined, discard: boolean, signal?: AbortSignal): Promise<Deleted>;
}

// Deleted は delete の結果。kept は、失うものがあって消さなかったもの。
export type Deleted = {
  readonly deleted: readonly agent.Agent[];
  readonly kept: readonly task.Remains[];
};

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

// deletedText は ws_delete の結果の文。消さなかったものは、1 体 1 行で理由を書く。
function deletedText({ deleted, kept }: Deleted): string {
  if (deleted.length === 0 && kept.length === 0) return "クローズ済みのエージェントはいません";
  const label = (a: agent.Agent) =>
    a.title === undefined ? a.name.toString() : `${a.name.toString()}（${a.title.toString()}）`;
  const lines: string[] = [];
  if (deleted.length > 0) lines.push(`削除しました: ${deleted.map(label).join("、")}`);
  if (kept.length > 0) {
    lines.push(
      "次のエージェントは、変更が残っているので削除していません。残った変更を利用者に伝え、捨ててよいと答えたものだけ、名前と discard を渡して削除してください",
      ...kept.map((r) => `${label(r.agent)}: ${remainsText(r)}`),
    );
  }
  return lines.join("\n");
}

// remainsText は、discard で失うものを並べた文。
function remainsText({ dirtiness }: task.Remains): string {
  const parts: string[] = [];
  if (dirtiness.uncommitted.length > 0) parts.push(`未コミットの変更（${dirtiness.uncommitted.join("、")}）`);
  if (dirtiness.unpushed > 0) parts.push(`未 push のコミット ${dirtiness.unpushed} 件`);
  if (dirtiness.submodules) parts.push("中の変更を確かめられないサブモジュール");
  return parts.join("、");
}

// askedChoice は ws_spawn の ai・model・effort を読む。空は「渡していない」。
// モデルは AI ごとに違うので、model だけを渡されたら断る。
function askedChoice(args: Readonly<Record<string, string>>): Pick<SpawnInput, "ai" | "model" | "effort"> {
  const [ai, id, effort] = [args["ai"] ?? "", args["model"] ?? "", args["effort"] ?? ""];
  if (id !== "" && ai === "") throw new ValidationError("model は ai と一緒に渡してください");
  return {
    ai: ai === "" ? undefined : model.parseAI(ai),
    model: model.parseID(id),
    effort: effort === "" ? undefined : model.parseEffort(effort),
  };
}

export function ok(text: string): ToolResult {
  return { text, isError: false };
}

// failure は理由をリードやエージェントに見せる、道具のエラーにする。
function failure(e: unknown): ToolResult {
  return { text: errorText(e), isError: true };
}

// guarded は処理が投げたものを道具のエラーにする。
export function guarded(
  fn: (args: Readonly<Record<string, string>>, signal?: AbortSignal, ask?: Ask) => Promise<ToolResult>,
): ToolSpec["handle"] {
  return async (args, signal, ask) => {
    try {
      return await fn(args, signal, ask);
    } catch (e) {
      return failure(e);
    }
  };
}

// ask を渡されなければ、確かめられないので許可しない。
export const refuse: Ask = async () => false;

// wsTools は役割 role のセッションに渡す道具を返す。ws_spawn と ws_add と ws_close と ws_reopen と ws_delete はリードだけに出す。
// ws_branch は両方に出すが、リードのものは切る worktree の名前も受ける。
// review(ワークスペースが spec の承認を求める)なら、エージェントに ws_spec、リードに ws_approve を足す。
// 道具の処理には、閉包に持った caller(このセッションを起動したエージェント)を渡す。CLI から届く値で呼び出し元を決めない。
// ws_spawn は review も渡し、作るエージェントの承認の状態を、このセッションが ws_approve を持つかにそろえる。
export function wsTools(role: agent.Role, caller: agent.ID, h: WsHandlers, review: boolean): ToolSpec[] {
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
        "リポにエージェントを 1 体作り、最初の指示を渡す。worktree とブランチを作ってエージェントを起動し、最初の指示を渡すまで待ってから、新しいエージェントの名前を返す(エージェントの返事は待たない)。呼ぶたびに新しいエージェントを作る(同じリポでも 2 体目になる)ので、作ったエージェントへの続きの指示は ws_msg で送り、ws_spawn で作り直さない。ai・model・effort は、利用者が指定したときだけ渡す(渡さなければ、アプリが利用者の設定などから決める)。断られたら、別の値で勝手にやり直さず、どうするかを利用者に聞く。",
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
        kind: {
          description:
            "作業の種類。いつも渡す。research(調べるだけで、変更しない)、design(設計や spec をまとめるまで)、implementation(コードや文書を変える)、review(できた変更を確かめて指摘する)のどれか。複数にまたがるなら、最後に出すものの種類にする(調べて実装まで、なら implementation)。どれにも当たらなければ implementation",
          optional: true,
        },
        ai: {
          description: "使う AI。claude か openai。利用者がこのエージェントの AI を指定したときだけ渡す",
          optional: true,
        },
        model: {
          description:
            "モデルの ID。利用者が指定したときだけ、ai と一緒に渡す。ID が分からなければ利用者の言葉のまま渡す(無ければ、選べる ID を返す)",
          optional: true,
        },
        effort: {
          description: "エフォート。low・medium・high・xhigh・max のどれか。利用者が指定したときだけ渡す",
          optional: true,
        },
      },
      handle: guarded(async (args, signal, ask = refuse) => {
        // 空は「渡していない」
        const raw = args["branch"] ?? "";
        const br = raw === "" ? undefined : branch.newName(raw);
        const kind = args["kind"] ?? "";
        const input: SpawnInput = {
          repo: args["repo"] ?? "",
          title: agent.newTitle(args["title"] ?? ""),
          branch: br,
          instruction: args["instruction"] ?? "",
          kind: kind === "" ? undefined : work.parseKind(kind),
          ...askedChoice(args),
        };
        const { agent: a, note } = await h.spawn(caller, input, review, ask, signal);
        return ok(note === undefined ? a.name.toString() : `${a.name.toString()}\n${note}`);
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
  if (role === "lead") {
    tools.push({
      name: "ws_delete",
      description:
        "閉じたエージェントを削除する。worktree と会話を消し、元に戻せない。利用者に片付けや削除を頼まれたときだけ使う(古いものはアプリが自動で消す)。push 済みのブランチと PR は残り、未 push のコミットはローカルのブランチに残る。未コミットの変更などがあるものは消さず、理由を返す",
      input: {
        name: {
          description: "削除するエージェントの名前。省くと、閉じたエージェントを全部削除する",
          optional: true,
        },
        discard: {
          description:
            "残った変更を見せたうえで、利用者が捨ててよいと答えたときだけ yes を渡す。変更もローカルのブランチも消す。name と一緒に渡す",
          optional: true,
        },
      },
      handle: guarded(async (args, signal) => {
        // 空は「渡していない」
        const raw = args["name"] ?? "";
        const name = raw === "" ? undefined : agent.newName(raw);
        const discard = args["discard"] ?? "";
        if (discard !== "" && discard !== "yes") throw new ValidationError("discard には yes だけを渡せます");
        return ok(deletedText(await h.delete(caller, name, discard === "yes", signal)));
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
  return tools;
}
