import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { settle } from "../app/apptest/settle";
import type * as attention from "../app/attention/watcher";
import { Watcher } from "../app/attention/watcher";
import * as tasktest from "../app/task/tasktest/fake";
import * as agent from "../domain/agent/agent";
import * as task from "../domain/task/task";
import * as timelinetest from "../timelinetest/timelinetest";
import { soloTask } from "./helpers.test";
import {
  type Dock,
  DockBadge,
  type NotificationClick,
  type NotificationOptions,
  type Notifications,
  Notifier,
  requestData,
} from "./notifier";

// FakeNotifications は Notifications のフェイク。出した通知と、押されたときの受け手を覚える。
class FakeNotifications implements Notifications {
  readonly shown: NotificationOptions[] = [];
  readonly listeners: ((c: NotificationClick) => void)[] = [];
  fail: unknown = undefined; // あれば showNotification は記録したあとでこれを投げる

  readonly showNotification = (o: NotificationOptions): string => {
    this.shown.push(o);
    if (this.fail !== undefined) throw this.fail;
    return o.id;
  };

  readonly onNotificationClick = (cb: (c: NotificationClick) => void): (() => void) => {
    this.listeners.push(cb);
    return () => {};
  };

  click(c: NotificationClick): void {
    for (const cb of this.listeners) cb(c);
  }
}

// FakeDock は Dock のフェイク。付けた文字を覚える。mac でないときと同じく false を返す。
class FakeDock implements Dock {
  readonly labels: string[] = [];

  readonly setBadge = (label: string): boolean => {
    this.labels.push(label);
    return false;
  };
}

const noticeTaskID = "0193f3a0-0000-7000-8000-000000000001";
const noticeAgentID = "0193f3a0-0000-7000-8000-000000000002";
const noticeID = `${noticeAgentID}/r1`;

function notice(): attention.Notice {
  return {
    request: { task: task.parseID(noticeTaskID), agent: agent.parseID(noticeAgentID), requestID: "r1" },
    title: "fix-login / stratus",
    body: "Bash の実行の許可を求めています",
  };
}

function ignoreOpen(_r: attention.Request): void {}
function onOpenRemote(): void {}

let infoed: Mock<typeof console.info>;
let logged: Mock<typeof console.error>;
beforeEach(() => {
  infoed = spyOn(console, "info").mockImplementation(() => {});
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  infoed.mockRestore();
  logged.mockRestore();
});

// Electrobun には起動・許可・消す API が無いので、start は押されたときの受け手を結んで許可のことをログに残すだけ、
// withdraw は何もしない。スレッドの ID も無いので渡さない
describe("TestNotifierSend", () => {
  test("NotifierSend", async () => {
    const c = new FakeNotifications();
    const n = new Notifier({ notifications: c, onOpen: ignoreOpen, onOpenRemote });
    n.start();
    expect(c.listeners).toHaveLength(1);
    expect(infoed).toHaveBeenCalledTimes(1);

    await n.notify(notice());
    expect(c.shown).toEqual([
      {
        id: noticeID,
        title: "fix-login / stratus",
        body: "Bash の実行の許可を求めています",
        data: { taskId: noticeTaskID, agentId: noticeAgentID, requestId: "r1" },
      },
    ]);

    await n.withdraw(notice().request);
    expect(c.shown).toHaveLength(1);
    expect(logged).not.toHaveBeenCalled();
  });
});

// Electrobun の押された通知には Error が無い。
// 受け手は ffi の threadsafe な JSCallback から投げっぱなしで呼ばれ、ネイティブ側を待たせないので、onOpen は同期で呼ぶ
describe("TestNotifierOpen", () => {
  // Click は行ごとに書き換えられる NotificationClick
  type Click = { -readonly [K in keyof NotificationClick]: NotificationClick[K] };
  // userInfo は送ったデータが macOS を通って返る形(JSON を読み直したもの)
  const userInfo = (): Record<string, unknown> =>
    JSON.parse(JSON.stringify(requestData(notice().request))) as Record<string, unknown>;
  const withValue =
    (key: string, value: unknown) =>
    (c: Click): void => {
      (c.data as Record<string, unknown>)[key] = value;
    };
  const tests: { name: string; change: (c: Click) => void; want: attention.Request[] }[] = [
    { name: "送った Data", change: () => {}, want: [notice().request] },
    { name: "Data が無い", change: (c) => delete c.data, want: [] },
    { name: "タスクの ID が壊れている", change: withValue("taskId", "x"), want: [] },
    { name: "エージェントの ID が壊れている", change: withValue("agentId", "x"), want: [] },
    { name: "エージェントの ID が文字列でない", change: withValue("agentId", 1), want: [] },
    { name: "確認の ID が文字列でない", change: withValue("requestId", 1), want: [] },
    { name: "確認の ID が空", change: withValue("requestId", ""), want: [] },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      const c = new FakeNotifications();
      const opened: attention.Request[] = [];
      const n = new Notifier({ notifications: c, onOpen: (r) => opened.push(r), onOpenRemote });
      n.start();

      const click: Click = { id: noticeID, data: userInfo(), actionIdentifier: "default" };
      tt.change(click);
      expect(() => c.click(click)).not.toThrow();
      expect(opened).toEqual(tt.want);
      expect(logged).toHaveBeenCalledTimes(tt.want.length === 0 ? 1 : 0);
    });
  }
});

// Electrobun には起動の失敗が無いので、通知を出せない環境(署名の無い開発中のアプリ、許可が無い)を
// showNotification が投げることで表す。notify も withdraw も投げずに解決する
describe("TestNotifierUnavailable", () => {
  test("NotifierUnavailable", async () => {
    const c = new FakeNotifications();
    c.fail = new Error("通知を出せません");
    const n = new Notifier({ notifications: c, onOpen: ignoreOpen, onOpenRemote });
    n.start();
    await expect(n.notify(notice())).resolves.toBeUndefined();
    await expect(n.withdraw(notice().request)).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledWith("通知を出せません", { id: noticeID, err: "通知を出せません" });
  });
});

describe("Notifier", () => {
  test("押された通知のデータがオブジェクトでなければ無視する", () => {
    const c = new FakeNotifications();
    const opened: attention.Request[] = [];
    const n = new Notifier({ notifications: c, onOpen: (r) => opened.push(r), onOpenRemote });
    n.start();
    for (const data of [null, "x", 1, true, [noticeTaskID, noticeAgentID, "r1"]]) {
      c.click({ id: noticeID, data, actionIdentifier: "default" });
    }
    expect(opened).toEqual([]);
    expect(logged).toHaveBeenCalledTimes(5);
  });

  test("start を 2 度呼んでも受け手は 1 つで、押された通知を 1 度だけ開く", () => {
    const c = new FakeNotifications();
    const opened: attention.Request[] = [];
    const n = new Notifier({ notifications: c, onOpen: (r) => opened.push(r), onOpenRemote });
    n.start();
    n.start();
    expect(c.listeners).toHaveLength(1);
    expect(infoed).toHaveBeenCalledTimes(1);
    c.click({ id: noticeID, data: requestData(notice().request), actionIdentifier: "default" });
    expect(opened).toEqual([notice().request]);
  });

  test("async の onOpen が reject してもログに残し、捕まえ損ねた rejection を残さない", async () => {
    const c = new FakeNotifications();
    const n = new Notifier({
      notifications: c,
      onOpenRemote,
      // oxlint-disable-next-line typescript/no-misused-promises -- async を渡されたときの振る舞いを確かめる
      onOpen: async () => {
        throw new Error("窓がありません");
      },
    });
    n.start();
    expect(() =>
      c.click({ id: noticeID, data: requestData(notice().request), actionIdentifier: "default" }),
    ).not.toThrow();
    await settle();
    expect(logged).toHaveBeenCalledWith("押された通知を開けません", { id: noticeID, err: "窓がありません" });
  });

  test("onOpen が投げても受け手は投げない", () => {
    const c = new FakeNotifications();
    const n = new Notifier({
      notifications: c,
      onOpenRemote,
      onOpen: () => {
        throw new Error("窓がありません");
      },
    });
    n.start();
    expect(() =>
      c.click({ id: noticeID, data: requestData(notice().request), actionIdentifier: "default" }),
    ).not.toThrow();
    expect(logged).toHaveBeenCalledWith("押された通知を開けません", { id: noticeID, err: "窓がありません" });
  });

  // Review Focus 4: 形の壊れたクリックと通知の失敗のあとも、見張りは動き続けてバッジが減る
  test("通知を出せず、壊れたクリックが届いても、見張りは動き続けてバッジは減る", async () => {
    const { tk, a } = soloTask();
    const tasks = new tasktest.Repository();
    tasks.items = [tk];
    const c = new FakeNotifications();
    c.fail = new Error("署名がありません");
    const dock = new FakeDock();
    const n = new Notifier({ notifications: c, onOpen: ignoreOpen, onOpenRemote });
    n.start();
    const w = new Watcher({ tasks, notifier: n, badge: new DockBadge(dock), focused: () => false, closeTimeoutMs: 50 });
    try {
      w.start();
      w.publish({
        type: "AgentEventAppended",
        agent: a.id,
        event: timelinetest.event({ kind: "permission_request", requestID: "r1", toolName: "Bash" }),
      });
      await settle();
      expect(c.shown).toHaveLength(1);
      c.click({ id: "壊れた", actionIdentifier: "default" });

      w.publish({
        type: "AgentEventAppended",
        agent: a.id,
        event: timelinetest.event({
          kind: "permission_resolved",
          requestID: "r1",
          outcome: "allow",
        }),
      });
      await settle();
      expect(dock.labels).toEqual(["1", ""]);
    } finally {
      await w.close();
    }
  });
});

describe("リモート接続の通知", () => {
  function started(onRemote: () => void = () => {}) {
    const c = new FakeNotifications();
    const opened: attention.Request[] = [];
    const n = new Notifier({ notifications: c, onOpen: (r) => opened.push(r), onOpenRemote: onRemote });
    n.start();
    return { c, n, opened };
  }

  test("決まった文だけを出し、ID は要求ごと、起動ごとに違う", () => {
    const { c, n } = started();
    n.notifyRemote("1");
    n.notifyRemote("2");
    const shown = { title: "別の PC が接続の許可を待っています", body: "", data: { kind: "remote" } } as const;
    // ID は下で確かめる。残りは丸ごと比べる(相手の名前などの項目が増えたら落ちる)
    expect(c.shown.map((o) => ({ ...o, id: "" }))).toEqual([
      { id: "", ...shown },
      { id: "", ...shown },
    ]);
    expect(c.shown[0]?.id).toMatch(/^remote\/.+\/1$/);
    expect(c.shown[1]?.id).toMatch(/^remote\/.+\/2$/);
    expect(c.shown[0]?.id).not.toBe(c.shown[1]?.id);

    // 再起動すると要求の番号は 1 に戻る。同じ ID だと、macOS に残っている前の通知を置き換えてしまう
    const restarted = started();
    restarted.n.notifyRemote("1");
    expect(restarted.c.shown[0]?.id).not.toBe(c.shown[0]?.id);
  });

  test("押すと窓を前に出すだけで、返事待ちとしては開かない", () => {
    let fronted = 0;
    const { c, n, opened } = started(() => fronted++);
    n.notifyRemote("1");
    // macOS を通って返る形(JSON を読み直したもの)
    const data: unknown = JSON.parse(JSON.stringify(c.shown[0]?.data));
    c.click({ id: "remote/1", data, actionIdentifier: "default" });
    expect(fronted).toBe(1);
    expect(opened).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });

  test("通知を出せなくても、窓を出せなくても、投げずにログに残す", () => {
    const { c, n } = started(() => {
      throw new Error("窓がありません");
    });
    c.fail = new Error("通知を出せません");
    expect(() => n.notifyRemote("1")).not.toThrow();
    const id = c.shown[0]?.id;
    expect(id).toMatch(/\/1$/);
    expect(logged).toHaveBeenCalledWith("通知を出せません", { id, err: "通知を出せません" });
    expect(() => c.click({ id: "remote/1", data: { kind: "remote" }, actionIdentifier: "default" })).not.toThrow();
    expect(logged).toHaveBeenCalledWith("押された通知を開けません", { id: "remote/1", err: "窓がありません" });
  });
});

describe("DockBadge", () => {
  test("0 なら消し、それ以外は件数を付ける。付けられなくても(false)投げない", async () => {
    const dock = new FakeDock();
    const b = new DockBadge(dock);
    await b.setCount(3);
    await b.setCount(0);
    await b.setCount(12);
    expect(dock.labels).toEqual(["3", "", "12"]);
  });
});
