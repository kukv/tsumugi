import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import { NotFoundError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { Attachments } from "./attachments";

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function open(): { s: Attachments; root: string } {
  const root = mkdtempSync(path.join(tmpdir(), "tsumugi-attachments-"));
  temps.push(root);
  return { s: new Attachments(fspath.newAbs(root)), root };
}

const gif = Buffer.from("R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const text = Buffer.from("hello");

test("コピーを <エージェント>/<添付>/<名前> に置き、読み直しても同じ添付になる", async () => {
  const { s, root } = open();
  const owner = agent.newID();
  const id = attachment.newID();
  const a = await s.save(owner, id, attachment.newName("画面.gif"), gif);
  expect(a.path.toString()).toBe(path.join(root, owner.toString(), id.toString(), "画面.gif"));
  expect(readFileSync(a.path.toString())).toEqual(gif);
  expect({ size: a.size, media: a.media, inline: a.inline }).toEqual({
    size: gif.length,
    media: "image/gif",
    inline: true,
  });
  expect(await s.find(owner, id)).toEqual(a);
  expect(Buffer.from((await s.read(owner, id)).data)).toEqual(gif);
});

test("画像でないファイルは、名前が画像でもそのまま渡すものにしない", async () => {
  const { s } = open();
  const a = await s.save(agent.newID(), attachment.newID(), attachment.newName("a.png"), text);
  expect({ media: a.media, inline: a.inline }).toEqual({ media: "", inline: false });
});

test("remove は 1 つだけ、delete はエージェントの分を全部消す。無くても投げない", async () => {
  const { s } = open();
  const owner = agent.newID();
  const [a, b] = [attachment.newID(), attachment.newID()];
  await s.save(owner, a, attachment.newName("a"), text);
  await s.save(owner, b, attachment.newName("b"), text);
  await s.remove(owner, a);
  await s.remove(owner, a);
  const e = await s.find(owner, a).catch((err: unknown) => err);
  expect(e).toBeInstanceOf(NotFoundError);
  expect((e as Error).message).toBe(`見つかりません: attachment ${a.toString()}`);
  expect((await s.find(owner, b)).name.toString()).toBe("b");
  await s.delete(owner);
  await s.delete(owner);
  expect(existsSync(s.dir(owner).toString())).toBe(false);
});
