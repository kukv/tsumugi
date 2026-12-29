import { afterEach, describe, expect, test } from "bun:test";
import { linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import { gitT, isolate, setup } from "../../git/helpers.test";
import { plantCommondirs } from "./commondir";
import { removeTemps, tempDir } from "./testutil.test";

setup();
afterEach(removeTemps);

// Linux でだけ使う。
describe.skipIf(process.platform === "win32")("plantCommondirs", () => {
  test("無ければ . を置いてパスを返す。もう一度呼んでも、同時に呼んでもよい", async () => {
    const dirs = [tempDir(), tempDir()];
    const files = dirs.map((d) => path.join(d, "commondir"));
    const plant = () => plantCommondirs(dirs.map((d) => fspath.newAbs(d)));
    for (const got of await Promise.all([plant(), plant(), plant()])) expect(got).toEqual(files);
    expect(await plant()).toEqual(files);
    for (const f of files) expect(readFileSync(f, "utf8")).toBe(".\n");
    // 書きかけを残さない
    for (const d of dirs) expect(readdirSync(d)).toEqual(["commondir"]);
  });

  test("改行の無い . は、そのまま使う", async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "commondir"), ".");
    await plantCommondirs([fspath.newAbs(dir)]);
    expect(readFileSync(path.join(dir, "commondir"), "utf8")).toBe(".");
  });

  const others: [string, (file: string) => void][] = [
    ["別の場所を指す", (f) => writeFileSync(f, "/evil\n")],
    ["空白の付いた .", (f) => writeFileSync(f, " .")],
    ["空のファイル", (f) => writeFileSync(f, "")],
    ["フォルダ", (f) => mkdirSync(f)],
    [
      ". を指すリンク",
      (f) => {
        writeFileSync(`${f}-real`, ".\n");
        symlinkSync(`${f}-real`, f);
      },
    ],
    ["行き先の無いリンク", (f) => symlinkSync(`${f}-none`, f)],
  ];
  for (const [title, make] of others) {
    test(`${title}なら、触らずに断る`, async () => {
      const dir = tempDir();
      make(path.join(dir, "commondir"));
      const before = readdirSync(dir);
      const e = await plantCommondirs([fspath.newAbs(dir)]).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toContain("見慣れない commondir");
      expect(readdirSync(dir)).toEqual(before);
    });
  }

  test("置く途中で落ちた起動の、一時の名前が残っていても、片づけて続ける", async () => {
    const dir = tempDir();
    const file = path.join(dir, "commondir");
    writeFileSync(`${file}.tsumugi-left`, ".\n");
    linkSync(`${file}.tsumugi-left`, file);
    await plantCommondirs([fspath.newAbs(dir)]);
    expect(readdirSync(dir)).toEqual(["commondir"]);
    expect(statSync(file).nlink).toBe(1);
  });

  test("ほかの名前からも書けるハードリンクなら、触らずに、理由を出して断る", async () => {
    const dir = tempDir();
    const file = path.join(dir, "commondir");
    writeFileSync(`${file}-real`, ".\n");
    linkSync(`${file}-real`, file);
    const e = await plantCommondirs([fspath.newAbs(dir)]).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toBe(
      new ConflictError(
        `リポジトリの .git の commondir が、ほかの名前のファイルとつながっているため、エージェントを起動できません。消してから、やり直してください: ${file}`,
      ).message,
    );
    expect(readdirSync(dir).toSorted()).toEqual(["commondir", "commondir-real"]);
  });

  test("置いても、本体の git はふだんどおり動く", async () => {
    isolate();
    const repo = tempDir();
    await gitT(repo, "init", "-q");
    const where = () =>
      gitT(repo, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel");
    const before = await where();
    await plantCommondirs([fspath.newAbs(path.join(repo, ".git"))]);
    expect(await where()).toBe(before);
    await gitT(repo, "commit", "-q", "--allow-empty", "-m", "x");
    expect(await gitT(repo, "status", "--porcelain")).toBe("");
  });
});
