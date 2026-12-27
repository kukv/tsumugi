import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { settle } from "../app/apptest/settle";
import * as attentiontest from "../app/attention/attentiontest/fake";
import { Watcher } from "../app/attention/watcher";
import { Service as SettingsService } from "../app/settings/service";
import * as tasktest from "../app/task/tasktest/fake";
import * as agent from "../domain/agent/agent";
import { ConflictError, NotFoundError, ValidationError } from "../domain/errors";
import * as repo from "../domain/repo/repo";
import * as settings from "../domain/settings/settings";
import * as task from "../domain/task/task";
import * as timeline from "../domain/timeline/timeline";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import type { CreateTaskInput, RepoInput, RepoOptionView } from "../rpc/views";
import { EnsureDirs, InMemorySettings, newEnv, leadTask, soloTask, stopLive } from "./helpers.test";
import { createInput, Service } from "./service";

afterEach(stopLive);

function alphaOf(tk: task.Task): workspace.Workspace {
  return workspace.open(tk.workspace, fspathtest.abs("/ws/alpha"), []);
}

function alpha(): workspace.Workspace {
  return workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
}

function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new Error(`${i} 番目がありません`);
  return x;
}

describe("TestServiceTree", () => {
  test("ServiceTree", async () => {
    const { tk, a } = soloTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);

    const got = await s.tree();
    expect(got.length).toBe(1);
    expect(at(got, 0).tasks.length).toBe(1);
    expect(at(at(got, 0).tasks, 0).agents.length).toBe(1);
    const ag = at(at(at(got, 0).tasks, 0).agents, 0);
    expect(ag.id).toBe(a.id.toString());
    expect(ag.status).toBe("stopped");
  });
});

describe("TestServiceRenameTask", () => {
  test("ServiceRenameTask", async () => {
    const { tk } = soloTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);

    // 付けると表示名が変わり、空にするとタスク名に戻る。Name は作ったときのタスク名のまま
    for (const c of [
      { title: "ログインの修正", want: "ログインの修正" },
      { title: "", want: "feature/login" },
    ]) {
      await s.renameTask(tk.id.toString(), c.title);
      const got = at(at(await s.tree(), 0).tasks, 0);
      expect({ title: got.title, name: got.name }).toEqual({ title: c.want, name: "feature/login" });
    }
  });
});

describe("TestServiceWarningsReturnsACopy", () => {
  test("ServiceWarningsReturnsACopy", async () => {
    const { s } = newEnv([], [], []);
    const got = await s.warnings();
    got[0] = "書き換え";
    expect(await s.warnings()).toEqual(["版が違います"]);
  });
});

// 版の確かめは窓のあとに回すので、warnings はそれが終わるまで待ってから返す
describe("warnings は確かめが終わるのを待つ", () => {
  test("ready が済むまで返さず、済んだあとに足された警告も返す", async () => {
    const list: string[] = [];
    let done: () => void = () => {};
    const ready = new Promise<void>((r) => {
      done = r;
    });
    const s = new Service({ ...newEnv([], [], []).deps, warnings: { list, ready } });
    let got: string[] | undefined;
    const p = s.warnings().then((w) => {
      got = w;
    });
    await settle();
    expect(got).toBeUndefined();
    list.push("Claude Code（claude）を実行できません");
    done();
    await p;
    expect(got).toEqual(["Claude Code（claude）を実行できません"]);
  });
});

// 選べないリポジトリも、見出しと理由つきで並べる
describe("TestReposView", () => {
  test("ReposView", async () => {
    const { s } = newEnv(
      [],
      [],
      [
        repo.judge(fspathtest.abs("/ghq/github.com/kukv/tsumugi"), true),
        repo.judge(fspathtest.abs("/ghq/github.com/kukv/no-origin"), false),
        repo.judge(fspathtest.abs("/ghq/github.com/kukv/bad name"), true),
      ],
    );
    const got = await s.repos();
    const label = (rest: string): string => "ghq" + path.sep + rest.replaceAll("/", path.sep);
    const want: RepoOptionView[] = [
      {
        path: fspathtest.path("/ghq/github.com/kukv/tsumugi"),
        name: "tsumugi",
        label: label("github.com/kukv/tsumugi"),
        problem: "",
      },
      {
        path: fspathtest.path("/ghq/github.com/kukv/no-origin"),
        name: "no-origin",
        label: label("github.com/kukv/no-origin"),
        problem: "origin がありません",
      },
      {
        path: fspathtest.path("/ghq/github.com/kukv/bad name"),
        name: "bad name",
        label: label("github.com/kukv/bad name"),
        problem: "フォルダ名に使えない文字があります",
      },
    ];
    expect(got).toEqual(want);
  });
});

describe("TestReposViewEmptyIsNotNil", () => {
  test("ReposViewEmptyIsNotNil", async () => {
    const { s } = newEnv([], [], []);
    expect(await s.repos()).toEqual([]);
  });
});

// 置き場所を保存したら、既存のワークスペースの取り込みを走らせる
describe("TestSaveLocationsImports", () => {
  test("SaveLocationsImports", async () => {
    const e = newEnv([], [], []);
    e.settings.saved = new settings.Settings({ locations: settings.zeroLocations });

    // 空の repoRoots
    await expect(e.s.saveLocations({ repoRoots: [], workspaceRoot: fspathtest.path("/w") })).rejects.toBeInstanceOf(
      ValidationError,
    );
    // 相対パス
    await expect(
      e.s.saveLocations({ repoRoots: ["src"], workspaceRoot: fspathtest.path("/w") }),
    ).rejects.toBeInstanceOf(ValidationError);
    // 空の workspaceRoot
    await expect(e.s.saveLocations({ repoRoots: [fspathtest.path("/src")], workspaceRoot: "" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(e.wsDirs.scanCalls).toBe(0);

    await e.s.saveLocations({
      repoRoots: [fspathtest.path("/src"), fspathtest.path("/ghq")],
      workspaceRoot: fspathtest.path("/w"),
    });
    expect(e.wsDirs.scanCalls).toBe(1);
    expect(at(e.wsDirs.scanRoots, 0).toString()).toBe(fspathtest.path("/w"));
    expect(e.wsRepo.importedFlag).toBe(true);
    const got = await e.s.settings();
    expect(got.ready).toBe(true);
    expect(got.repoRoots).toEqual([fspathtest.path("/src"), fspathtest.path("/ghq")]);
    expect(got.workspaceRoot).toBe(fspathtest.path("/w"));
  });
});

describe("TestCheckLocation", () => {
  const tests = [
    { path: fspathtest.path("/src"), want: { exists: true, repos: 2 } },
    { path: fspathtest.path("/nowhere"), want: { exists: false, repos: 0 } },
  ];
  for (const tt of tests) {
    test(`CheckLocation(${tt.path})`, async () => {
      const { s } = newEnv([], [], []);
      expect(await s.checkLocation(tt.path)).toEqual(tt.want);
    });
  }
  for (const bad of ["", "src"]) {
    test(`CheckLocation(${JSON.stringify(bad)}) は入力の誤り`, async () => {
      const { s } = newEnv([], [], []);
      await expect(s.checkLocation(bad)).rejects.toBeInstanceOf(ValidationError);
    });
  }
});

// エージェントの repo は置き場所からの見出し、repoPath は本体の絶対パス
describe("TestServiceTreeUsesLabel", () => {
  test("ServiceTreeUsesLabel", async () => {
    const { tk } = soloTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);
    const ag = at(at(at(await s.tree(), 0).tasks, 0).agents, 0);
    expect(ag.repo).toBe(path.join("ghq", "github.com", "kukv", "tsumugi"));
    expect(ag.repoPath).toBe(fspathtest.path("/ghq/github.com/kukv/tsumugi"));
  });
});

describe("TestServiceCreateWorkspace", () => {
  test("ServiceCreateWorkspace", async () => {
    const { s, wsRepo } = newEnv([], [], []);
    await s.createWorkspace("alpha");
    expect(wsRepo.items.map((w) => w.name.toString())).toEqual(["alpha"]);
  });
});

describe("TestServiceCloseWorkspace", () => {
  test("ServiceCloseWorkspace", async () => {
    const { s } = newEnv([alpha()], [], []);
    expect(await s.closeWorkspace("alpha", false)).toEqual({ dirKept: false, dir: "" });
    expect(await s.tree()).toEqual([]);
  });

  // 消さなかったときは、残したディレクトリを返す
  test("中にほかのファイルがあって消さなかったら、dirKept とそのパス", async () => {
    const e = newEnv([alpha()], [], []);
    e.wsDirs.onlyLinks = false;
    expect(await e.s.closeWorkspace("alpha", true)).toEqual({ dirKept: true, dir: fspathtest.path("/ws/alpha") });
  });
});

describe("tree の各ワークスペースに specReview が入る", () => {
  test("要るものと要らないもの", async () => {
    const beta = workspace.open(workspace.newName("beta"), fspathtest.abs("/ws/beta"), [], false);
    const { s } = newEnv([alpha(), beta], [], []);
    expect((await s.tree()).map((w) => [w.name, w.specReview])).toEqual([
      ["alpha", true],
      ["beta", false],
    ]);
  });
});

describe("setSpecReview", () => {
  test("切り替えると tree の値が変わる", async () => {
    const { s } = newEnv([alpha()], [], []);
    await s.setSpecReview("alpha", false);
    expect(at(await s.tree(), 0).specReview).toBe(false);
  });

  test("要らないにすると承認待ちのエージェントを承認済みにして保存し、要るにしても戻さない", async () => {
    const { tk } = leadTask();
    const pending = tk.with({ agents: tk.agents.map((a) => a.with({ approval: agent.approvalPending })) });
    const { s, tasks } = newEnv([alphaOf(tk)], [pending], []);
    await s.setSpecReview("alpha", false);
    const approved = (await tasks.find(tk.id)).agents.map((a) => a.approval);
    expect(approved).toEqual(tk.agents.map(() => agent.approvalApproved));
    await s.setSpecReview("alpha", true);
    expect((await tasks.find(tk.id)).agents.map((a) => a.approval)).toEqual(approved);
  });

  test("居ない名前は NotFoundError、正しくない名前は入力の誤り", async () => {
    const { s } = newEnv([], [], []);
    await expect(s.setSpecReview("nope", false)).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.setSpecReview("", false)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("tree の各ワークスペースに sandbox が入る", () => {
  test("使うものと外したもの", async () => {
    const beta = workspace.open(workspace.newName("beta"), fspathtest.abs("/ws/beta"), [], true, false);
    const { s } = newEnv([alpha(), beta], [], []);
    expect((await s.tree()).map((w) => [w.name, w.sandbox])).toEqual([
      ["alpha", true],
      ["beta", false],
    ]);
  });
});

describe("setSandbox", () => {
  test("切り替えると tree の値が変わる", async () => {
    const { s } = newEnv([alpha()], [], []);
    await s.setSandbox("alpha", false);
    expect(at(await s.tree(), 0).sandbox).toBe(false);
  });

  test("居ない名前は NotFoundError、正しくない名前は入力の誤り", async () => {
    const { s } = newEnv([], [], []);
    await expect(s.setSandbox("nope", false)).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.setSandbox("", false)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("openPolicy", () => {
  test("用意した方針ファイルのパスを openPath に渡す", async () => {
    const e = newEnv([alpha()], [], []);
    await e.s.openPolicy("alpha");
    const want = fspathtest.abs("/ws/alpha").join(workspace.policy.fileName);
    expect(e.openedPaths).toEqual([want.toString()]);
    expect(e.wsDirs.policies.get(want.toString())).toBe(workspace.policy.strictTemplate);
  });

  test("開けなければ ConflictError", async () => {
    const { deps } = newEnv([alpha()], [], []);
    const s = new Service({ ...deps, openPath: () => false });
    const err = await s.openPolicy("alpha").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("いまの状態ではできません: 方針ファイルを開けません");
  });

  test("居ない名前は NotFoundError で、開かない", async () => {
    const e = newEnv([], [], []);
    await expect(e.s.openPolicy("nope")).rejects.toBeInstanceOf(NotFoundError);
    expect(e.openedPaths).toEqual([]);
  });
});

describe("TestServiceCloseWorkspaceRejectsInvalidName", () => {
  test("ServiceCloseWorkspaceRejectsInvalidName", async () => {
    const { s } = newEnv([], [], []);
    await expect(s.closeWorkspace("", false)).rejects.toBeInstanceOf(ValidationError);
  });
});

// 画面から来た文字列が値オブジェクトにならないときは、app を呼ぶ前に入力の誤りとして返す
describe("TestServiceRejectsInvalidInput", () => {
  const valid: CreateTaskInput = {
    workspace: "alpha",
    name: "feature/login",
    repos: [
      { repo: fspathtest.path("/ghq/github.com/kukv/tsumugi"), base: "" },
      { repo: fspathtest.path("/ghq/github.com/kukv/stratus"), base: "" },
    ],
    firstMessage: "",
  };
  // withRepo は 2 つ目のリポを差し替える(先頭だけでなく、どの項目も確かめることを示す)
  const withRepo = (in_: CreateTaskInput, r: RepoInput): CreateTaskInput => ({
    ...in_,
    repos: [at(in_.repos, 0), r],
  });
  const withName = (in_: CreateTaskInput, name: string): CreateTaskInput => ({ ...in_, name });
  const withWorkspace = (in_: CreateTaskInput, w: string): CreateTaskInput => ({ ...in_, workspace: w });

  const tests: { name: string; call: (s: Service) => Promise<unknown> }[] = [
    { name: "CreateWorkspace", call: (s) => s.createWorkspace("") },
    { name: "RenameTask のタスク ID", call: (s) => s.renameTask("x", "名前") },
    { name: "RenameTask の名前", call: (s) => s.renameTask(task.newID().toString(), "a\nb") },
    { name: "CreateTask のワークスペース", call: (s) => s.createTask(withWorkspace(valid, "")) },
    { name: "CreateTask のタスク名", call: (s) => s.createTask(withName(valid, "a\nb")) },
    { name: "CreateTask の空のリポ", call: (s) => s.createTask(withRepo(valid, { repo: "", base: "" })) },
    {
      name: "CreateTask の形の悪い元のブランチ",
      call: (s) =>
        s.createTask(withRepo(valid, { repo: fspathtest.path("/ghq/github.com/kukv/stratus"), base: "a..b" })),
    },
    { name: "Timeline", call: (s) => s.timeline("x") },
    { name: "Rewrite", call: (s) => s.rewrite("x", "m1", "直して") },
    { name: "Send", call: (s) => s.send("x", "直して", []) },
    { name: "Interrupt", call: (s) => s.interrupt("x") },
    { name: "RespondPermission", call: (s) => s.respondPermission("x", "r1", true) },
    { name: "AnswerQuestion", call: (s) => s.answerQuestion("x", "r1", []) },
    { name: "CheckClose", call: (s) => s.checkClose("x") },
    { name: "CloseTask", call: (s) => s.closeTask("x") },
    { name: "DiscardTask", call: (s) => s.discardTask("x") },
    { name: "ArchiveTask", call: (s) => s.archiveTask("x") },
    { name: "RestoreTask", call: (s) => s.restoreTask("x") },
  ];
  for (const tt of tests) {
    test(tt.name, async () => {
      const { s, wsRepo } = newEnv([], [], []);
      await expect(tt.call(s)).rejects.toBeInstanceOf(ValidationError);
      expect(wsRepo.items).toEqual([]);
    });
  }
});

describe("TestCreateInput", () => {
  test("CreateInput", () => {
    const got = createInput({
      workspace: "alpha",
      name: "ログインの callback URL を揃える",
      repos: [
        { repo: fspathtest.path("/ghq/github.com/kukv/tsumugi"), base: "" },
        { repo: fspathtest.path("/ghq/github.com/kukv/stratus"), base: "develop" },
      ],
      firstMessage: "",
    });
    expect(got.workspace.toString()).toBe("alpha");
    expect(got.name.toString()).toBe("ログインの callback URL を揃える");
    expect(got.repos.length).toBe(2);
    // 元のブランチが空なら空の値のまま(デフォルトブランチを使う)
    expect(at(got.repos, 0).repo.toString()).toBe(fspathtest.path("/ghq/github.com/kukv/tsumugi"));
    expect(at(got.repos, 0).base.isZero()).toBe(true);
    expect(at(got.repos, 1).repo.toString()).toBe(fspathtest.path("/ghq/github.com/kukv/stratus"));
    expect(at(got.repos, 1).base.toString()).toBe("develop");
  });
});

// 最初の指示は、リポの数に関わらずリードに送る
describe("TestServiceCreateTaskSendsFirstMessage", () => {
  const tests = [
    {
      name: "リポ 1 つ",
      repos: [{ repo: fspathtest.path("/ghq/github.com/kukv/tsumugi"), base: "" }],
      wantCwd: fspathtest.path("/ws/alpha/tasks/feature-login"),
    },
    {
      name: "リポ 2 つ",
      repos: [
        { repo: fspathtest.path("/ghq/github.com/kukv/tsumugi"), base: "" },
        { repo: fspathtest.path("/ghq/github.com/kukv/stratus"), base: "" },
      ],
      wantCwd: fspathtest.path("/ws/alpha/tasks/feature-login"),
    },
  ];
  for (const tt of tests) {
    test(tt.name, async () => {
      const e = newEnv([alpha()], [], []);
      const tv = await e.s.createTask({
        workspace: "alpha",
        name: "feature/login",
        repos: tt.repos,
        firstMessage: "直して",
      });
      const starts = e.cli.starts();
      expect(starts.map((st) => st.cwd.toString())).toEqual([tt.wantCwd]);
      expect(e.cli.last().sent()).toEqual(["直して"]);
      expect(tv.agents.map((a) => a.worktree)).toEqual([tt.wantCwd]);
    });
  }
});

// 利用者がリードのいるタスクのエージェントに送ると、リードにも知らせる(orchestration.Service.sendFromUser)
describe("TestServiceSendTellsLead", () => {
  test("ServiceSendTellsLead", async () => {
    const { tk, o, a } = leadTask();
    const e = newEnv([], [tk], []);

    await e.s.send(a.id.toString(), "直して", []);
    // エージェント、続けてリード
    expect(e.cli.starts().map((st) => st.cwd.toString())).toEqual([a.worktree.toString(), o.worktree.toString()]);
  });
});

// ソケットを先に閉じることは確かめない。ws のソケットが無く(道具はアプリの中で動く)、
// 終了の片づけはサービスでなく main/shutdown.ts(T6)に置き、その順はそちらのテストで確かめる。

// 見ている会話の確認は通知しない。空の ID は「見ている会話なし」なので、また通知する
describe("setViewing は見ている会話を通知から外す", () => {
  test("見ている会話の確認は通知せず、壊れた ID は断り、空の ID にするとまた通知する", async () => {
    const { tk, a } = soloTask();
    const log = new attentiontest.Log();
    const tasks = new tasktest.Repository();
    tasks.items = [tk];
    const w = new Watcher({
      tasks,
      notifier: new attentiontest.Notifier(log),
      badge: new attentiontest.Badge(log),
      focused: () => true,
    });
    w.start();
    try {
      const { deps } = newEnv([], [], []);
      const s = new Service({ ...deps, attention: w });
      // ask は確認を 1 つ出し、見張りが calls 回目の呼び出しまで済ませるのを待つ
      const ask = async (requestID: string, calls: number): Promise<void> => {
        w.publish({
          type: "AgentEventAppended",
          agent: a.id,
          event: new timeline.Event({ kind: timeline.kindPermission, requestID, toolName: "Bash" }),
        });
        await log.waitFor(calls, 1000);
        await settle();
      };

      await s.setViewing(a.id.toString());
      await ask("r1", 1);
      // 壊れた ID は断り、見ている会話は変えない
      await expect(s.setViewing("x")).rejects.toBeInstanceOf(ValidationError);
      await ask("r2", 2);
      await s.setViewing("");
      await ask("r3", 4);

      const notified = log.all().flatMap((c) => (c.method === "Notify" ? [c.notice.request.requestID] : []));
      expect(notified).toEqual(["r3"]);
    } finally {
      await w.close();
    }
  });
});

// 置き場所が未設定でも、repoRoots は null でなく [] で画面に届く
describe("TestServiceSettings", () => {
  test("ServiceSettings", async () => {
    const { deps } = newEnv([], [], []);
    const s = new Service({
      ...deps,
      settings: new SettingsService({ r: new InMemorySettings(), d: new EnsureDirs() }),
    });
    expect(await s.settings()).toEqual({ repoRoots: [], workspaceRoot: "", ready: false });
  });
});

// Electrobun のダイアログは Deps で受ける
describe("PickFolder", () => {
  test("選んだフォルダを返す", async () => {
    const e = newEnv([], [], []);
    e.picked.push(fspathtest.path("/src"));
    expect(await e.s.pickFolder()).toBe(fspathtest.path("/src"));
  });

  test("取り消したら空", async () => {
    const e = newEnv([], [], []);
    expect(await e.s.pickFolder()).toBe("");
  });
});

// http と https だけを通す
describe("OpenUrl", () => {
  for (const url of ["https://github.com/kukv/tsumugi/pull/1", "http://localhost:3000/"]) {
    test(`${url} は開く`, async () => {
      const e = newEnv([], [], []);
      await e.s.openUrl(url);
      expect(e.opened).toEqual([url]);
    });
  }

  test("確かめた形(URL の href)で開く", async () => {
    const e = newEnv([], [], []);
    await e.s.openUrl("HTTPS://GitHub.com/kukv/a b");
    expect(e.opened).toEqual(["https://github.com/kukv/a%20b"]);
  });

  test("開けなければ、入力の誤りでないエラーを投げる", async () => {
    const { deps } = newEnv([], [], []);
    const s = new Service({ ...deps, openExternal: () => false });
    const err = await s.openUrl("https://github.com/").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe('URL "https://github.com/" を開けませんでした');
  });

  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "x-apple.systempreferences:", "github.com", ""]) {
    test(`${JSON.stringify(url)} は入力の誤りで、開かない`, async () => {
      const e = newEnv([], [], []);
      await expect(e.s.openUrl(url)).rejects.toBeInstanceOf(ValidationError);
      expect(e.opened).toEqual([]);
    });
  }
});

// 起動のときに分かった ghq root を返す
describe("SuggestedRepoRoot", () => {
  test("候補を返す", () => {
    const { s } = newEnv([], [], []);
    expect(s.suggestedRepoRoot()).toBe(fspathtest.path("/Users/me/ghq"));
  });
});

describe("モデルとエフォート", () => {
  test("選んだものが木に出る。空は既定で、知らない段階は断る", async () => {
    const { tk } = soloTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);
    const id = tk.id.toString();
    const chosen = async () => {
      const t = at(at(await s.tree(), 0).tasks, 0);
      return { model: t.model, effort: t.effort };
    };
    expect(await chosen()).toEqual({ model: "", effort: "" });
    await s.setModel(id, { model: "opus", effort: "high" });
    expect(await chosen()).toEqual({ model: "opus", effort: "high" });
    await expect(s.setModel(id, { model: "opus", effort: "超" })).rejects.toBeInstanceOf(ValidationError);
    await s.setModel(id, { model: "", effort: "" });
    expect(await chosen()).toEqual({ model: "", effort: "" });
  });

  test("一覧を取れていなくても、既定は選べる", async () => {
    const { s } = newEnv([], [], []);
    expect(await s.models()).toEqual([{ id: "", name: "既定", efforts: ["low", "medium", "high", "xhigh", "max"] }]);
  });
});

describe("添付", () => {
  test("付けたものを送ると、会話に出て中身を取り出せる", async () => {
    const { tk, a } = leadTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);
    const id = a.id.toString();
    const f = await s.addAttachment(id, "/tmp/画面.png", "aGVsbG8=");
    expect(f).toEqual({ id: f.id, name: "画面.png", size: 5, image: true });
    await s.send(id, "", [f.id]);
    expect(at(await s.timeline(id), 0).attachments).toEqual([f]);
    expect(await s.attachmentData(id, f.id)).toEqual({ media: "image/png", data: "aGVsbG8=" });
  });

  test("外した添付では送れず、会話にも残らない", async () => {
    const { tk, a } = leadTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);
    const id = a.id.toString();
    const f = await s.addAttachment(id, "a.txt", "");
    await s.removeAttachment(id, f.id);
    await expect(s.send(id, "見て", [f.id])).rejects.toBeInstanceOf(NotFoundError);
    expect(await s.timeline(id)).toEqual([]);
  });
});

describe("アーカイブ", () => {
  test("アーカイブすると tree の archivedTasks に移り、戻すと tasks に戻る", async () => {
    const { tk } = soloTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);
    const id = tk.id.toString();
    const ids = async () => {
      const w = at(await s.tree(), 0);
      return { tasks: w.tasks.map((t) => t.id), archived: w.archivedTasks.map((t) => t.id) };
    };

    await s.archiveTask(id);
    expect(await ids()).toEqual({ tasks: [], archived: [id] });
    await s.restoreTask(id);
    expect(await ids()).toEqual({ tasks: [id], archived: [] });
  });
});

describe("renameWorkspace", () => {
  test("title だけが変わり、タスクは同じワークスペースに残る", async () => {
    const { tk } = soloTask();
    const { s } = newEnv([alphaOf(tk)], [tk], []);
    const before = at(await s.tree(), 0);
    expect(before.title).toBe(before.name);
    await s.renameWorkspace(before.name, " 自宅 ");
    expect(await s.tree()).toEqual([{ ...before, title: "自宅" }]);
    expect(before.tasks.length).toBe(1);
  });

  test("居ない名前は NotFoundError、正しくない名前は入力の誤り", async () => {
    const { s } = newEnv([alpha()], [], []);
    await expect(s.renameWorkspace("nope", "自宅")).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.renameWorkspace("alpha", " ")).rejects.toBeInstanceOf(ValidationError);
  });
});
