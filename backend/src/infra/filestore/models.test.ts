import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import * as model from "../../domain/model/model";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

test("一覧を保存して読み戻す。無ければ空", async () => {
  const dir = abs(tempDir());
  expect(await open(dir).models().last()).toEqual([]);
  const want = [
    new model.Model({ id: model.newID("opus"), name: "Opus", efforts: ["low", "max"] }),
    new model.Model({ id: model.newID("haiku"), name: "Haiku", efforts: [] }),
  ];
  await open(dir).models().saveLast(want);
  expect(await open(dir).models().last()).toEqual(want);
});

test("壊れたファイルは理由を添えて投げる", async () => {
  const dir = abs(tempDir());
  writeFileSync(dir.join("models.json").toString(), "{", { mode: 0o600 });
  await expect(open(dir).models().last()).rejects.toThrow("models.json が壊れています: ");
});
