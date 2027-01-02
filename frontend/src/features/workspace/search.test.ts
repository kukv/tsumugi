import { expect, test } from "vitest";
import { sampleTask, sampleTree } from "../../testing/samples";
import { type RemoteHits, search } from "./search";

const tree = [
  { ...sampleTree[0], archivedTasks: [{ ...sampleTask, id: "old", title: "old-login", groupId: "" }] },
  sampleTree[1],
];
const remote: RemoteHits[] = [
  {
    peerId: "p",
    peerName: "desk",
    workspaces: [{ title: "login 用", tasks: [{ id: "r", title: "remote-LOGIN", agents: [] }] }],
  },
];
const found = (query: string) => search(tree, remote, query).map((r) => [r.kind, r.title, r.place]);

test("一覧の順に、アーカイブ済みと相手の PC も含めて、大文字小文字を区別せず部分一致で並べる", () => {
  expect(found("Login")).toEqual([
    ["task", "fix-warden-login", "home-lab"],
    ["archived", "old-login", "home-lab / アーカイブ済み"],
    ["task", "feat/login", "task-mgmt"],
    ["remote", "remote-LOGIN", "相手の PC: desk"],
  ]);
});

test("ワークスペースやグループの名前に当たったら、その行だけを出して中のタスクは並べない", () => {
  expect(found("home-lab")).toEqual([["workspace", "home-lab", ""]]);
  expect(found("認証")).toEqual([["group", "認証まわり", "home-lab"]]);
});

test("グループの中のタスクは、場所にグループ名を添える", () => {
  expect(found("コールバック")).toEqual([["task", "コールバックを揃える", "home-lab / 認証まわり"]]);
});

test("空(空白だけ)なら何も並べない", () => {
  expect(found("  ")).toEqual([]);
});
