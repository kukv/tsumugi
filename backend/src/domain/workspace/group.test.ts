import { expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import * as workspace from "./workspace";

const empty = () => workspace.open(workspace.newName("work"), fspath.newAbs(fspathtest.path("/w/work")), []);
const group = (title: string): workspace.Group => ({
  id: workspace.newGroupID(),
  title: workspace.newGroupTitle(title),
});

test("グループ名は前後の空白を除き、コードポイントで数える", () => {
  const title = "😀".repeat(100);
  expect(workspace.newGroupTitle(`　${title} `).toString()).toBe(title);
});

test.each([
  ["　 ", "グループの名前を入力してください"],
  ["あ".repeat(101), "グループの名前は 100 文字までです"],
  ["a\nb", "グループの名前に制御文字は使えません"],
])("不正なグループ名 %j を断る", (raw, message) => {
  const run = () => workspace.newGroupTitle(raw);
  expect(run).toThrow(ValidationError);
  expect(run).toThrow(`入力が正しくありません: ${message}`);
});

test("グループ ID は UUIDv7 で作り、文字列から読み戻せる", () => {
  const id = workspace.newGroupID();
  expect(id.toString()).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  expect(workspace.parseGroupID(id.toString()).equals(id)).toBe(true);
  const run = () => workspace.parseGroupID("bad");
  expect(run).toThrow(ValidationError);
  expect(run).toThrow('入力が正しくありません: グループの ID "bad" が正しくありません');
});

test("大文字と小文字だけが違うグループ名を追加できない", () => {
  const ws = workspace.addGroup(empty(), group("Login"));
  const run = () => workspace.addGroup(ws, group("login"));
  expect(run).toThrow(ConflictError);
  expect(run).toThrow("いまの状態ではできません: 同じ名前のグループがあります: login");
});

test("自分のグループ名の大文字と小文字だけを変えても、作った順は変わらない", () => {
  const login = group("Login");
  const other = group("Other");
  const ws = workspace.addGroup(workspace.addGroup(empty(), login), other);
  const title = workspace.newGroupTitle("login");
  expect(workspace.renameGroup(ws, login.id, title).groups).toEqual([{ ...login, title }, other]);
  expect(ws.groups).toEqual([login, other]);
});

test("存在しないグループの名前を変えられない", () => {
  const id = workspace.newGroupID();
  const run = () => workspace.renameGroup(empty(), id, workspace.newGroupTitle("login"));
  expect(run).toThrow(NotFoundError);
  expect(run).toThrow(`見つかりません: グループ ${id.toString()}`);
});

test("グループを解除しても、ほかのグループの順は変わらない", () => {
  const first = group("First");
  const second = group("Second");
  const third = group("Third");
  const ws = [first, second, third].reduce(workspace.addGroup, empty());
  expect(workspace.removeGroup(ws, second.id).groups).toEqual([first, third]);
});
