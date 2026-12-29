import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { saveSvg } from "./downloads";

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-downloads-"));
  temps.push(dir);
  return dir;
}

test("同じ名前があれば上書きせず、番号を付けて置く", async () => {
  const dir = temp();
  expect(await saveSvg(fspath.newAbs(dir), "<svg>1</svg>")).toBe("diagram.svg");
  expect(await saveSvg(fspath.newAbs(dir), "<svg>2</svg>")).toBe("diagram-2.svg");
  expect(readFileSync(path.join(dir, "diagram.svg"), "utf8")).toBe("<svg>1</svg>");
  expect(readFileSync(path.join(dir, "diagram-2.svg"), "utf8")).toBe("<svg>2</svg>");
});

test("フォルダに書けなければ、理由の分かる ConflictError を投げる", async () => {
  const err = await saveSvg(fspath.newAbs(path.join(temp(), "none")), "<svg/>").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConflictError);
  expect((err as Error).message).toBe(new ConflictError("ダウンロードフォルダに保存できません").message);
});
