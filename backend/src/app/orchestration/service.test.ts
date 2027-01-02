import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError, ValidationError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as timelinetest from "../../timelinetest/timelinetest";
import { Recorder } from "../apptest/recorder";
import { settle } from "../apptest/settle";
import * as attachmenttest from "../attachment/attachmenttest/fake";
import type { StartOptions } from "../session/cli";
import { isQueued } from "../session/errors";
import { Manager } from "../session/manager";
import * as sessiontest from "../session/sessiontest/fake";
import * as tasktest from "../task/tasktest/fake";
import {
  addedOf,
  allow,
  at,
  caught,
  message,
  newAgent,
  newEnv,
  now,
  leadOf,
  queued,
  teamTask,
  unasked,
} from "./helpers.test";
import * as orchestrationtest from "./orchestrationtest/fake";
import { Service } from "./service";
import { type Member, membersText, wsTools } from "./tools";

const title = agent.newTitle("ログインの修正");

describe("TestSpawnDeliversFirstInstruction", () => {
  test("SpawnDeliversFirstInstruction", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const created = newAgent("stratus");
    e.spawner.agent = created;
    e.spawner.added = addedOf(created);

    const br = branch.newName("align-url");
    const got = await e.svc.spawn(
      leadOf(tk).id,
      {
        repo: fspathtest.path("/ghq/github.com/kukv/stratus"),
        branch: br,
        title,
        instruction: "README を直して",
        ...unasked,
      },
      true,
      allow,
    );
    expect(got).toEqual({ agent: created, reason: undefined });
    expect(e.log.methods()).toEqual(["RequireSpawnable", "Add", "Spawn", "Deliver", "RefreshSandbox"]);
    const calls = e.log.calls();
    const sp = at(calls, 2);
    expect(sp.task).toEqual(tk.id);
    expect(sp.ref).toBe("stratus");
    expect(sp.branch).toEqual(br);
    expect(sp.title).toEqual(title);
    expect(sp.review).toBe(true);
    const d = at(calls, 3);
    expect(d.agent).toEqual(created.id);
    expect(d.event).toEqual(message("lead", undefined, "README を直して"));
    // 増やしたエージェントの worktree を、動いているリードの範囲に入れる
    expect(at(calls, 4).agent).toEqual(leadOf(tk).id);
  });
});

describe("TestBranchCutsForCaller", () => {
  test("BranchCutsForCaller", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const br = branch.newName("align-url");

    const got = await e.svc.branch(at(tk.agents, 1).id, br, undefined);
    expect(got).toEqual(br);
    const calls = e.log.calls();
    expect(calls.length).toBe(1);
    const c = at(calls, 0);
    expect(c.method).toBe("CutBranch");
    expect(c.task).toEqual(tk.id);
    expect(c.agent).toEqual(at(tk.agents, 1).id);
    expect(c.branch).toEqual(br);
  });
});

describe("TestBranchCutsLeadWorktree", () => {
  test("リードは worktree を渡して cutLeadBranch を呼ぶ", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const br = branch.newName("align-url");
    const nimbus = agent.newName("nimbus");

    expect(await e.svc.branch(leadOf(tk).id, br, nimbus)).toEqual(br);
    expect(e.log.calls()).toEqual([{ method: "CutLeadBranch", task: tk.id, worktree: nimbus, branch: br }]);
  });

  test("エージェントが worktree を渡すと、何も呼ばずに ConflictError", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const err = await caught(e.svc.branch(at(tk.agents, 0).id, branch.newName("align-url"), agent.newName("nimbus")));
    expect(err).toBeInstanceOf(ConflictError);
    expect(e.log.calls()).toEqual([]);
  });
});

describe("TestBranchByUnknownAgent", () => {
  test("BranchByUnknownAgent", async () => {
    const e = newEnv(teamTask());
    await expect(e.svc.branch(agent.newID(), branch.newName("align-url"), undefined)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(e.log.calls()).toEqual([]);
  });
});

describe("TestSpawnByAgentIsRejected", () => {
  test("SpawnByAgentIsRejected", async () => {
    const tk = teamTask();
    const e = newEnv(tk);

    const err = await caught(
      e.svc.spawn(
        at(tk.agents, 0).id,
        { repo: "aurora", branch: undefined, title, instruction: "増やして", ...unasked },
        true,
        allow,
      ),
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("いまの状態ではできません: リードだけが使えます");
    expect(e.log.calls()).toEqual([]);
  });
});

describe("TestSpawnPassesSpawnerError", () => {
  test("SpawnPassesSpawnerError", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const err = new ConflictError("エージェントは 5 体までです");
    e.spawner.added = addedOf(newAgent("aurora"), false);
    e.spawner.err = err;

    await expect(
      e.svc.spawn(
        leadOf(tk).id,
        { repo: "aurora", branch: undefined, title, instruction: "増やして", ...unasked },
        true,
        allow,
      ),
    ).rejects.toBe(err);
    // 足したリポは残るので、作れなくてもリードの範囲を組み直す
    expect(e.log.methods()).toEqual(["RequireSpawnable", "Add", "Spawn", "RefreshSandbox"]);
  });
});

// ws_spawn は、タスクに無いリポなら先に足してから作る(もうあれば add は何もしない)。
// 作るときは、足した(か、もうあった)チェックアウトの名前を渡す。
describe("TestSpawnAddsRepoFirst", () => {
  test("足したチェックアウトの名前で作る", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const created = newAgent("nimbus");
    e.spawner.agent = created;
    e.spawner.added = addedOf(created);

    await e.svc.spawn(
      leadOf(tk).id,
      {
        repo: fspathtest.path("/r/a/nimbus"),
        branch: branch.newName("align-url"),
        title,
        instruction: "直して",
        ...unasked,
      },
      true,
      allow,
    );
    const calls = e.log.calls();
    expect(e.log.methods()).toEqual(["RequireSpawnable", "Add", "Spawn", "Deliver", "RefreshSandbox"]);
    const ad = at(calls, 1);
    expect(ad.task).toEqual(tk.id);
    expect(ad.ref).toBe(fspathtest.path("/r/a/nimbus"));
    expect(ad.branch).toBeUndefined();
    expect(at(calls, 2).ref).toBe("nimbus");
  });
});

describe("TestSpawnAddFails", () => {
  test("足せなければ作らず、指示も届けない", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.agent = newAgent("nimbus");
    const err = new ConflictError("デフォルトブランチが分かりません");
    e.spawner.addErr = err;

    await expect(
      e.svc.spawn(
        leadOf(tk).id,
        { repo: "nimbus", branch: undefined, title, instruction: "直して", ...unasked },
        true,
        allow,
      ),
    ).rejects.toBe(err);
    expect(e.log.methods()).toEqual(["RequireSpawnable", "Add"]);
  });
});

// ws_spawn は、先に分かる理由(ブランチ名・ブランチの空き・上限)で断るとき、リポを足さない。
describe("TestSpawnChecksBeforeAdd", () => {
  test("確かめるときは、リポの指定とブランチ名をそのまま渡す", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.agent = newAgent("nimbus");
    e.spawner.added = addedOf(newAgent("nimbus"));
    const br = branch.newName("align-url");
    await e.svc.spawn(
      leadOf(tk).id,
      { repo: "nimbus", branch: br, title, instruction: "直して", ...unasked },
      true,
      allow,
    );
    expect(at(e.log.calls(), 0)).toEqual({ method: "RequireSpawnable", task: tk.id, ref: "nimbus", branch: br });
  });

  test("断られたら、リポを足さない", async () => {
    const err = new ValidationError("ブランチ名を決めて渡してください");
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.agent = newAgent("nimbus");
    e.spawner.added = addedOf(newAgent("nimbus"));
    e.spawner.checkErr = err;
    await expect(
      e.svc.spawn(
        leadOf(tk).id,
        { repo: "nimbus", branch: undefined, title, instruction: "直して", ...unasked },
        true,
        allow,
      ),
    ).rejects.toBe(err);
    expect(e.log.methods()).toEqual(["RequireSpawnable"]);
  });
});

// 後でしか分からない理由で作れなかったときは、足したリポを残し、この呼び出しで足したときだけそう伝える。
describe("TestSpawnReportsAddedRepoWhenSpawnFails", () => {
  test("足したリポは残し、エラー文に足したままだと書く", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.added = addedOf(newAgent("nimbus"), true);
    const boom = new Error("git switch -c に失敗しました");
    e.spawner.err = boom;
    const err = await caught(
      e.svc.spawn(
        leadOf(tk).id,
        { repo: "nimbus", branch: undefined, title, instruction: "直して", ...unasked },
        true,
        allow,
      ),
    );
    expect((err as Error).cause).toBe(boom);
    expect((err as Error).message).toBe("git switch -c に失敗しました\nリポジトリ nimbus はタスクに追加したままです。");
    expect(e.log.methods()).toEqual(["RequireSpawnable", "Add", "Spawn", "RefreshSandbox"]);
  });
});

describe("TestAddRequiresLead", () => {
  test("エージェントが呼ぶと断り、足さない", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const err = await caught(e.svc.add(at(tk.agents, 0).id, { repo: "nimbus", base: undefined }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("いまの状態ではできません: リードだけが使えます");
    expect(e.log.calls()).toEqual([]);
  });

  test("リードが呼ぶと、タスクに repo と base を渡して足す", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const want = addedOf(newAgent("nimbus"));
    e.spawner.added = want;
    const got = await e.svc.add(leadOf(tk).id, { repo: "nimbus", base: branch.newName("develop") });
    expect(got).toBe(want);
    expect(e.log.calls()).toEqual([
      { method: "Add", task: tk.id, ref: "nimbus", branch: branch.newName("develop") },
      // 足したリポを、動いているリードの範囲に入れる
      { method: "RefreshSandbox", agent: leadOf(tk).id },
    ]);
  });
});

// 取り消されても足したリポと worktree は残りうるので、範囲の送り直しには signal を渡さない。
describe("TestRefreshSandboxIgnoresSignal", () => {
  test("spawn", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.agent = newAgent("nimbus");
    e.spawner.added = addedOf(newAgent("nimbus"));
    const signal = new AbortController().signal;
    await e.svc.spawn(
      leadOf(tk).id,
      { repo: "nimbus", branch: undefined, title, instruction: "直して", ...unasked },
      true,
      allow,
      signal,
    );
    expect(e.log.calls().at(-1)).toEqual({ method: "RefreshSandbox", agent: leadOf(tk).id });
  });

  test("add", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.added = addedOf(newAgent("nimbus"));
    const signal = new AbortController().signal;
    await e.svc.add(leadOf(tk).id, { repo: "nimbus", base: undefined }, signal);
    expect(e.log.calls().at(-1)).toEqual({ method: "RefreshSandbox", agent: leadOf(tk).id });
  });
});

// エージェントを作ったあとで最初の指示を届けられなかったときは、作ったことと、やり直さないことを伝える。
describe("TestSpawnReportsCreatedAgentWhenDeliverFails", () => {
  test("溜めてある: 次に起動したときに届く", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.agent = newAgent("stratus");
    e.spawner.added = addedOf(newAgent("stratus"));
    const q = queued();
    e.sessions.deliverErr = q;
    const err = await caught(
      e.svc.spawn(
        leadOf(tk).id,
        { repo: "stratus", branch: undefined, title, instruction: "直して", ...unasked },
        true,
        allow,
      ),
    );
    expect(isQueued(err)).toBe(true);
    expect((err as Error).cause).toBe(q);
    expect((err as Error).message).toBe(
      "エージェント stratus を作りましたが、起動できませんでした。最初の指示は溜めてあり、次に起動したときに届きます。ws_spawn をやり直さないでください: 受け付けて溜めてあります。次に起動したときに届きます: 起動できません",
    );
    // 作ったエージェントの worktree は残るので、リードの範囲を組み直す
    expect(e.log.methods().at(-1)).toBe("RefreshSandbox");
  });

  test("記録の前に失敗した: 溜まっていないので ws_msg で送り直してもらう", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.agent = newAgent("stratus");
    e.spawner.added = addedOf(newAgent("stratus"));
    const boom = new Error("書けません");
    e.sessions.deliverErr = boom;
    const err = await caught(
      e.svc.spawn(
        leadOf(tk).id,
        { repo: "stratus", branch: undefined, title, instruction: "直して", ...unasked },
        true,
        allow,
      ),
    );
    expect(isQueued(err)).toBe(false);
    expect((err as Error).cause).toBe(boom);
    expect((err as Error).message).toBe(
      "エージェント stratus を作りましたが、最初の指示を届けられませんでした。ws_spawn はやり直さず、ws_msg で指示を送ってください: 書けません",
    );
  });
});

describe("TestMessageRoutes", () => {
  const tk = teamTask();
  const br = at(tk.agents, 0);

  test("エージェント → リード", async () => {
    const e = newEnv(tk);
    await e.svc.message(br.id, agent.leadName(), "終わりました");
    const calls = e.log.calls();
    expect(calls.length).toBe(1);
    expect(at(calls, 0).method).toBe("Deliver");
    expect(at(calls, 0).agent).toEqual(leadOf(tk).id);
    expect(at(calls, 0).event).toEqual(message("aurora", undefined, "終わりました"));
  });

  test("リード → エージェント", async () => {
    const e = newEnv(tk);
    await e.svc.message(leadOf(tk).id, br.name, "直して");
    const calls = e.log.calls();
    expect(calls.length).toBe(1);
    expect(at(calls, 0).agent).toEqual(br.id);
    expect(at(calls, 0).event).toEqual(message("lead", undefined, "直して"));
  });

  test("エージェント → 別のエージェント", async () => {
    const e = newEnv(tk);
    await expect(e.svc.message(br.id, at(tk.agents, 1).name, "やあ")).rejects.toBeInstanceOf(ValidationError);
    expect(e.log.calls()).toEqual([]);
  });

  test("どのタスクにもいない送り手", async () => {
    const e = newEnv(tk);
    await expect(e.svc.message(agent.newID(), agent.leadName(), "やあ")).rejects.toBeInstanceOf(NotFoundError);
  });
});

// 記録して溜めたあとの失敗は QueuedError のまま返し、送り手が送り直さないと分かるようにする。記録の前の失敗はそのまま返す。
describe("TestMessageDistinguishesQueued", () => {
  test("MessageDistinguishesQueued", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const q = queued();
    e.sessions.deliverErr = q;
    await expect(e.svc.message(at(tk.agents, 0).id, agent.leadName(), "終わりました")).rejects.toBe(q);

    const retired = new ConflictError("終了したタスクです");
    e.sessions.deliverErr = retired;
    const err = await caught(e.svc.message(at(tk.agents, 0).id, agent.leadName(), "終わりました"));
    expect(err).toBe(retired);
    expect(isQueued(err)).toBe(false);
  });
});

describe("TestMembersListsAgentsWithStatus", () => {
  test("誰が呼んでも、リードを除いた同じタスクのエージェント", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.sessions.statuses.set(at(tk.agents, 0).id.toString(), "working");
    e.sessions.statuses.set(leadOf(tk).id.toString(), "idle");

    for (const caller of [leadOf(tk).id, at(tk.agents, 1).id]) {
      const got = await e.svc.list(caller);
      const want: Member[] = [
        { agent: at(tk.agents, 0), status: "working" },
        { agent: at(tk.agents, 1), status: "stopped" },
      ];
      expect(got).toEqual(want);
    }
  });

  test("知らないエージェント", async () => {
    const e = newEnv(teamTask());
    await expect(e.svc.list(agent.newID())).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("TestSendFromUserCopiesToLead", () => {
  const tk = teamTask();
  const br = at(tk.agents, 0);

  test("リードのいるタスクのエージェント: 送ってから、リードに知らせる", async () => {
    const e = newEnv(tk);
    await e.svc.sendFromUser(br.id, "ここも見て", []);
    expect(e.log.methods()).toEqual(["Send", "Deliver"]);
    const calls = e.log.calls();
    expect(at(calls, 0).agent).toEqual(br.id);
    expect(at(calls, 0).text).toBe("ここも見て");
    expect(at(calls, 1).agent).toEqual(leadOf(tk).id);
    expect(at(calls, 1).event).toEqual(message(undefined, "aurora", "ここも見て"));
  });

  test("添付はエージェントに渡し、リードには名前だけを知らせる", async () => {
    const e = newEnv(tk);
    const file = fileOf("画面.png");
    await e.svc.sendFromUser(br.id, "", [file]);
    const calls = e.log.calls();
    expect(at(calls, 0).attachments).toEqual([file]);
    expect(at(calls, 1).event).toEqual(message(undefined, "aurora", "添付ファイル: 画面.png"));
  });

  test("リード本人に送る: 知らせない", async () => {
    const e = newEnv(tk);
    await e.svc.sendFromUser(leadOf(tk).id, "進めて", []);
    expect(e.log.methods()).toEqual(["Send"]);
  });
});

describe("別の PC から届いた文", () => {
  const tk = teamTask();
  const br = at(tk.agents, 0);
  const m = { text: "ここも見て", via: "書斎の PC", admit: () => {} };

  test("受け付けたら、別の PC から届いた印を付けた写しをリードに届ける", async () => {
    const e = newEnv(tk);
    expect(await e.svc.sendFromPeer(br.id, m)).toEqual({ kind: "accepted" });
    expect(e.log.methods()).toEqual(["Receive", "Deliver"]);
    expect(at(e.log.calls(), 1).agent).toEqual(leadOf(tk).id);
    const copy = { ...message(undefined, "aurora", "ここも見て"), via: m.via };
    expect(at(e.log.calls(), 1).event).toEqual(copy);
  });

  test("写しが終わるのを待たずに返す", async () => {
    const e = newEnv(tk);
    const held = Promise.withResolvers<void>();
    e.sessions.deliverGate = held.promise;
    expect(await e.svc.sendFromPeer(br.id, m)).toEqual({ kind: "accepted" });
    held.resolve();
  });

  // エラーの文は届いた文を持ちうるので、種類だけを残す
  test("写しに失敗しても、受け付けたと返し、ログには種類だけを残す", async () => {
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv(tk);
      e.sessions.deliverErr = new TypeError(`書けません ${m.text}`);
      expect(await e.svc.sendFromPeer(br.id, m)).toEqual({ kind: "accepted" });
      await settle();
      expect(errLog.mock.calls).toEqual([
        [
          "リードに利用者の発言を知らせられません",
          { agent: br.id.toString(), lead: leadOf(tk).id.toString(), err: "TypeError" },
        ],
      ]);
    } finally {
      errLog.mockRestore();
    }
  });

  test.each([{ kind: "recorded" }, { kind: "unconfirmed", messageID: "m1" }] as const)(
    "$kind は、リードに知らせない",
    async (received) => {
      const e = newEnv(tk);
      e.sessions.received = received;
      expect(await e.svc.sendFromPeer(br.id, m)).toEqual(received);
      await settle();
      expect(e.log.methods()).toEqual(["Receive"]);
    },
  );

  test("受けられなければ投げ、知らせない", async () => {
    const e = newEnv(tk);
    const refused = new ConflictError("終了したタスクです");
    e.sessions.receiveErr = refused;
    await expect(e.svc.sendFromPeer(br.id, m)).rejects.toBe(refused);
    expect(e.log.methods()).toEqual(["Receive"]);
  });

  test("リード本人に届いた文は、写しを作らない", async () => {
    const e = newEnv(tk);
    await e.svc.sendFromPeer(leadOf(tk).id, m);
    expect(e.log.methods()).toEqual(["Receive"]);
  });
});

describe("TestSendFromUserErrors", () => {
  const tk = teamTask();
  const br = at(tk.agents, 0);

  test("送れなければ知らせない", async () => {
    const e = newEnv(tk);
    const refused = new ConflictError("終了したタスクです");
    e.sessions.sendErr = refused;
    await expect(e.svc.sendFromUser(br.id, "ここも見て", [])).rejects.toBe(refused);
    expect(e.log.methods()).toEqual(["Send"]);
  });

  // エージェントには届いているので、エラーを返すと利用者が送り直して二重に届く
  test("Send が通ったら、知らせが溜まっただけでも、記録の前に失敗しても成功にする", async () => {
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const copyErr of [queued(), new Error("書けません")]) {
        const e = newEnv(tk);
        e.sessions.deliverErr = copyErr;
        await e.svc.sendFromUser(br.id, "ここも見て", []);
        expect(e.log.methods()).toEqual(["Send", "Deliver"]);
      }
      expect(errLog).toHaveBeenCalledTimes(2);
      expect(errLog.mock.calls[1]).toEqual([
        "リードに利用者の発言を知らせられません",
        { agent: br.id.toString(), lead: leadOf(tk).id.toString(), err: "書けません" },
      ]);
    } finally {
      errLog.mockRestore();
    }
  });

  test("知らないエージェント", async () => {
    const e = newEnv(tk);
    await expect(e.svc.sendFromUser(agent.newID(), "やあ", [])).rejects.toBeInstanceOf(NotFoundError);
  });
});

function fileOf(name: string): attachment.Attachment {
  return new attachment.Attachment({
    id: attachment.newID(),
    name: attachment.newName(name),
    path: fspathtest.abs("/att/画面.png"),
    size: 1,
    media: "image/png",
    inline: true,
  });
}

// 利用者がエージェントの会話で発言を書き直したら、送信と同じくリードに写しを届ける
describe("TestRewriteFromUser", () => {
  const tk = teamTask();
  const br = at(tk.agents, 0);

  test("エージェントの会話: 書き直してから、リードに知らせる", async () => {
    const e = newEnv(tk);
    await e.svc.rewriteFromUser(br.id, "m1", "こう直して");
    expect(e.log.calls()).toEqual([
      { method: "Rewrite", agent: br.id, messageID: "m1", text: "こう直して", review: true },
      {
        method: "Deliver",
        agent: leadOf(tk).id,
        event: message(undefined, "aurora", "（前の発言を書き直しました）\nこう直して"),
      },
    ]);
  });

  test("承認の依頼を取り下げたら、写しにも書く", async () => {
    const e = newEnv(tk);
    e.sessions.withdrawn = true;
    await e.svc.rewriteFromUser(br.id, "m1", "こう直して");
    expect(at(e.log.calls(), 1).event?.text).toBe(
      "（前の発言を書き直しました）\nこの前に届いた spec の承認の依頼は取り下げです。\nこう直して",
    );
  });

  test("リードの会話: 知らせない", async () => {
    const e = newEnv(tk);
    await e.svc.rewriteFromUser(leadOf(tk).id, "m1", "進めて");
    expect(e.log.methods()).toEqual(["Rewrite"]);
  });

  test("書き直せなければ知らせず、そのまま投げる", async () => {
    const e = newEnv(tk);
    const refused = new ConflictError("この発言は編集できません");
    e.sessions.rewriteErr = refused;
    await expect(e.svc.rewriteFromUser(br.id, "m1", "直して")).rejects.toBe(refused);
    expect(e.log.methods()).toEqual(["Rewrite"]);
  });

  test("写しが届かなくても成功にする", async () => {
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv(tk);
      e.sessions.deliverErr = new Error("書けません");
      await e.svc.rewriteFromUser(br.id, "m1", "直して");
      expect(errLog).toHaveBeenCalledTimes(1);
    } finally {
      errLog.mockRestore();
    }
  });

  test("引き継いだ添付は、写しに名前だけ書く", async () => {
    const e = newEnv(tk);
    e.sessions.kept = [fileOf("画面.png")];
    await e.svc.rewriteFromUser(br.id, "m1", "こう直して");
    expect(at(e.log.calls(), 1).event?.text).toBe("（前の発言を書き直しました）\nこう直して\n\n添付ファイル: 画面.png");
  });
});

// 本文の無いメッセージや指示は「［X より］」だけが届くので断る。ws_spawn ではエージェントも作らない。
describe("TestRejectsEmptyText", () => {
  const tk = teamTask();
  for (const text of ["", " \n\t　"]) {
    test(JSON.stringify(text), async () => {
      const e = newEnv(tk);
      e.spawner.agent = newAgent("stratus");
      const spawnErr = await caught(
        e.svc.spawn(
          leadOf(tk).id,
          { repo: "stratus", branch: undefined, title, instruction: text, ...unasked },
          true,
          allow,
        ),
      );
      expect(spawnErr).toBeInstanceOf(ValidationError);
      expect((spawnErr as Error).message).toBe(
        "入力が正しくありません: 最初の指示が空です。エージェントに渡す指示を書いてください",
      );
      const msgErr = await caught(e.svc.message(at(tk.agents, 0).id, agent.leadName(), text));
      expect(msgErr).toBeInstanceOf(ValidationError);
      expect((msgErr as Error).message).toBe("入力が正しくありません: 本文が空です。送る文を書いてください");
      expect(e.log.calls()).toEqual([]);
    });
  }
});

// ws_ls とソロから移したときの引き継ぎが使う一覧の文。1 体 1 行で、エージェントがいなければそう書く。
// membersText は段階 4 で tools.ts に置いた。
describe("TestMembersText", () => {
  test("MembersText", () => {
    const br = newAgent("aurora");
    const zt = newAgent("warden-tf");
    const app = newAgent("app").with({ branch: undefined });
    const got = membersText([
      { agent: br, status: "working" },
      { agent: zt, status: "idle" },
      { agent: app, status: "idle" },
    ]);
    const want =
      "aurora: リポ " +
      fspathtest.path("/ghq/github.com/kukv/aurora") +
      "、ブランチ fix-login、状態 working\n" +
      "warden-tf: リポ " +
      fspathtest.path("/ghq/github.com/kukv/warden-tf") +
      "、ブランチ fix-login、状態 idle\n" +
      "app: リポ " +
      fspathtest.path("/ghq/github.com/kukv/app") +
      "、ブランチなし、状態 idle";
    expect(got).toBe(want);
    expect(membersText([])).toBe("エージェントはいません");
  });
});

// 使用率を取るためだけに CLI を起動する指定。
const probe: StartOptions = {
  cwd: fspath.zeroAbs,
  systemPrompt: "",
  choice: model.defaultChoice,
  resume: undefined,
  resumeAt: "",
  configRoot: undefined,
  pluginDir: fspath.zeroAbs,
  env: [],
  permissionMode: "",
  allowedTools: [],
  disallowedTools: [],
  readable: [],
  hidden: [],
  guard: undefined,
  sandbox: undefined,
  tools: [],
};

// Service を wsTools に渡して ws_msg を呼ぶと、相手のエージェントに Manager を通して届く
// (道具の処理が Service を直に呼ぶ)。
describe("wsTools から Manager へ", () => {
  const live: Manager[] = [];
  afterEach(async () => {
    await Promise.all(live.splice(0).map((m) => m.stopAll()));
  });

  function newManagerEnv() {
    const tk = teamTask();
    const watch = new sessiontest.Watch();
    const cli = new sessiontest.Adapter(watch);
    const store = new sessiontest.AgentStore(watch, tk);
    const tl = new sessiontest.Timeline(watch);
    const box = new sessiontest.Outbox(watch);
    const m = new Manager({
      clis: { claude: cli, openai: cli },
      agents: store,
      timeline: tl,
      outbox: box,
      publisher: new Recorder(),
      commands: new sessiontest.CommandStore(watch),
      models: new sessiontest.ModelStore(watch),
      attachments: new attachmenttest.Store(fspathtest.abs("/app/attachments")),
      applied: new sessiontest.AppliedStore(),
      contexts: new sessiontest.ContextStore(),
      configRoots: new sessiontest.ConfigRoots(),
      spec: async (_t, a) => ({
        cwd: a.worktree,
        systemPrompt: "role",
        choice: model.defaultChoice,
        resume: undefined,
        resumeAt: "",
        configRoot: undefined,
        pluginDir: fspath.zeroAbs,
        env: [],
        permissionMode: "",
        allowedTools: [],
        disallowedTools: [],
        readable: [],
        hidden: [],
        guard: undefined,
        sandbox: undefined,
        tools: [],
      }),
      now: () => now,
      newMessageID: () => "m1",
      settings: { load: async () => new settings.Settings({ locations: undefined }) },
      probes: { claude: probe, openai: probe },
    });
    live.push(m);
    const svc = new Service({
      tasks: store,
      spawner: new orchestrationtest.Spawner(new orchestrationtest.Log()),
      sessions: m,
      timeline: tl,
      reviews: { required: async () => true },
      settings: new tasktest.Settings(),
      models: { last: async () => [] },
      now: () => now,
    });
    return { tk, cli, tl, box, m, svc };
  }

  function wsMsg(tools: ReturnType<typeof wsTools>) {
    const t = tools.find((x) => x.name === "ws_msg");
    if (t === undefined) throw new Error("ws_msg が無い");
    return t;
  }

  test("リードの ws_msg が、止まっているエージェントを起こして届く", async () => {
    const env = newManagerEnv();
    const o = leadOf(env.tk);
    const br = at(env.tk.agents, 0);
    const tools = wsTools("lead", o.id, env.svc, false);

    const res = await wsMsg(tools).handle({ to: "aurora", text: "直して" });
    expect(res).toEqual({ text: "aurora に送りました", isError: false });
    expect(env.cli.starts().length).toBe(1);
    expect(env.cli.last().sent()).toEqual(["［lead より］直して"]);
    expect(await env.tl.list(br.id)).toEqual([
      timelinetest.event({ ...message("lead", undefined, "直して"), messageID: "m1" }),
    ]);
    expect(await env.box.list(br.id)).toEqual([]);
  });

  test("宛先を起動できなければ、溜めたと答える", async () => {
    const env = newManagerEnv();
    const o = leadOf(env.tk);
    const br = at(env.tk.agents, 0);
    env.cli.failStart(new Error("起動できません"));
    const start = spyOn(env.cli, "start");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const tools = wsTools("lead", o.id, env.svc, false);
      const res = await wsMsg(tools).handle({ to: "aurora", text: "直して" });
      expect(res.isError).toBe(false);
      expect(res.text).toBe(
        "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。",
      );
      expect(await env.box.list(br.id)).toEqual([
        timelinetest.event({ ...message("lead", undefined, "直して"), messageID: "m1" }),
      ]);
      // 起動を試みてから溜めたことを、決まった文とキーで残す
      expect(start).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("ws_msg の宛先を起動できず、溜めました", {
        caller: o.id.toString(),
        to: "aurora",
        err: "受け付けて溜めてあります。次に起動したときに届きます: 起動できません",
      });
    } finally {
      warn.mockRestore();
      start.mockRestore();
    }
  });
});

describe("TestSubmitSpec", () => {
  const head = "［spec の承認の依頼］\nws_approve で通すか、ws_msg で理由を送って差し戻してください。\n";

  test("エージェントの spec を、頭を付けてエージェントの名前でリードに届ける", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    await e.svc.submitSpec(at(tk.agents, 0).id, "ログインを直す");
    const calls = e.log.calls();
    expect(calls.map((c) => c.method)).toEqual(["Deliver"]);
    expect(at(calls, 0).agent).toEqual(leadOf(tk).id);
    expect(at(calls, 0).event).toEqual(message("aurora", undefined, head + "ログインを直す"));
  });

  test("溜まっただけなら QueuedError をそのまま投げる", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const q = queued();
    e.sessions.deliverErr = q;
    await expect(e.svc.submitSpec(at(tk.agents, 0).id, "x")).rejects.toBe(q);
  });

  test("本文が空白だけなら ValidationError で、何も届けない", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    await expect(e.svc.submitSpec(at(tk.agents, 0).id, " \n ")).rejects.toBeInstanceOf(ValidationError);
    expect(e.log.calls()).toEqual([]);
  });

  test("リードが呼ぶと ConflictError で、何も届けない", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    await expect(e.svc.submitSpec(leadOf(tk).id, "x")).rejects.toBeInstanceOf(ConflictError);
    expect(e.log.calls()).toEqual([]);
  });
});

describe("TestApproveTool", () => {
  const notice = "リードが spec を承認しました。実装に入ってください。";

  test("通したらエージェントに承認の知らせを届け、承認して届けたと返す", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const br = at(tk.agents, 0);
    expect(await e.svc.approve(leadOf(tk).id, br.name)).toEqual({ approved: true, notified: true });
    const calls = e.log.calls();
    expect(calls.map((c) => c.method)).toEqual(["Approve", "Deliver"]);
    expect(at(calls, 0).task).toEqual(tk.id);
    expect(at(calls, 0).worktree).toEqual(br.name);
    expect(at(calls, 1).agent).toEqual(br.id);
    expect(at(calls, 1).event).toEqual(message("lead", undefined, notice));
  });

  test("もう承認済みなら知らせを届けず、承認していないと返す", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    e.spawner.approved = false;
    expect(await e.svc.approve(leadOf(tk).id, at(tk.agents, 0).name)).toEqual({
      approved: false,
      notified: false,
    });
    expect(e.log.methods()).toEqual(["Approve"]);
  });

  test("リードでない caller は ConflictError で、承認しない", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    await expect(e.svc.approve(at(tk.agents, 0).id, at(tk.agents, 1).name)).rejects.toBeInstanceOf(ConflictError);
    expect(e.log.calls()).toEqual([]);
  });
});

describe("エージェントを閉じる・開き直す", () => {
  test("リードの依頼は、名前のエージェントを、動いていれば断る形で閉じ、開き直す", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const a = at(tk.agents, 0);
    expect(await e.svc.close(leadOf(tk).id, a.name)).toBe(true);
    expect(await e.svc.reopen(leadOf(tk).id, a.name)).toBe(true);
    expect(e.log.calls()).toMatchObject([
      { method: "CloseAgent", agent: a.id, review: false },
      { method: "ReopenAgent", agent: a.id },
    ]);
  });

  test("リードでない caller は ConflictError で、何もしない", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const [a, b] = [at(tk.agents, 0), at(tk.agents, 1)];
    await expect(e.svc.close(a.id, b.name)).rejects.toBeInstanceOf(ConflictError);
    await expect(e.svc.reopen(a.id, b.name)).rejects.toBeInstanceOf(ConflictError);
    expect(e.log.calls()).toEqual([]);
  });
});

describe("delete", () => {
  // aurora だけを閉じたタスク
  function closedTask() {
    const tk = teamTask();
    const a = at(tk.agents, 0);
    return { tk: task.closeAgent(tk, a.id, new Date(0)), a };
  }

  test("名前を省くと閉じたものだけを消し、消さなかったものを分けて返す", async () => {
    const { tk, a } = closedTask();
    const e = newEnv(tk);
    const got = await e.svc.delete(leadOf(tk).id, undefined, false);
    expect(got.deleted.map((x) => x.id)).toEqual([a.id]);
    expect(e.log.calls()).toMatchObject([{ method: "DeleteAgent", agent: a.id, review: false }]);

    const kept = [{ agent: at(tk.agents, 0), dirtiness: new task.Dirtiness({ uncommitted: ["a"] }), stray: 0 }];
    e.spawner.kept = kept;
    expect(await e.svc.delete(leadOf(tk).id, a.name, false)).toEqual({ deleted: [], kept });
  });

  test("名前の無い discard と、リードでない caller は断る", async () => {
    const { tk, a } = closedTask();
    const e = newEnv(tk);
    await expect(e.svc.delete(leadOf(tk).id, undefined, true)).rejects.toThrow(
      "入力が正しくありません: 変更ごと消すときは、エージェントの名前を 1 体ずつ渡してください",
    );
    await expect(e.svc.delete(at(tk.agents, 1).id, a.name, false)).rejects.toBeInstanceOf(ConflictError);
    expect(e.log.calls()).toEqual([]);
  });
});

describe("TestApproveDeliverFails", () => {
  test("承認したあと知らせが溜まっただけなら、ログに残して承認したと返す", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const tk = teamTask();
      const e = newEnv(tk);
      e.sessions.deliverErr = queued();
      expect(await e.svc.approve(leadOf(tk).id, at(tk.agents, 0).name)).toEqual({
        approved: true,
        notified: true,
      });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("溜められずに失敗しても、ログに残して成功にし、ws_msg で伝えるよう返す", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const tk = teamTask();
      const e = newEnv(tk);
      e.sessions.deliverErr = new Error("boom");
      expect(await e.svc.approve(leadOf(tk).id, at(tk.agents, 0).name)).toEqual({
        approved: true,
        notified: false,
      });
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });

  test("取り消されたら signal.reason をそのまま投げる", async () => {
    const tk = teamTask();
    const e = newEnv(tk);
    const c = new AbortController();
    c.abort();
    e.sessions.deliverErr = c.signal.reason;
    await expect(e.svc.approve(leadOf(tk).id, at(tk.agents, 0).name, c.signal)).rejects.toBe(c.signal.reason);
  });
});
