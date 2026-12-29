import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import { run } from "../../proc/proc";
import { removeTemps, tempDir, tempToolCache } from "./testutil.test";
import { envScript, prepareToolCache } from "./toolcache";

afterEach(removeTemps);

describe("envScript", () => {
  // 流したあとの npm_config_cache と X を返す。
  async function after(script: string, sandbox: string): Promise<string> {
    const env = { SANDBOX_RUNTIME: sandbox, npm_config_cache: "/user/npm", X: "" };
    return (await run("sh", ["-c", `${script}\nprintf %s "$npm_config_cache $X"`], { env })).stdout;
  }

  test.skipIf(process.platform === "win32")("サンドボックスの中でだけ、専用のキャッシュに向ける", async () => {
    const script = envScript("/c/it's a cache", "");
    expect(await after(script, "1")).toBe("/c/it's a cache/npm ");
    expect(await after(script, "")).toBe("/user/npm ");
  });

  test.skipIf(process.platform === "win32")("利用者のファイルを先に流し、無くなっていても続ける", async () => {
    const user = path.join(tempDir(), "user env.sh");
    writeFileSync(user, "export X=user npm_config_cache=/user/other\n");
    expect(await after(envScript("/c", user), "1")).toBe("/c/npm user");
    expect(await after(envScript("/c", user), "")).toBe("/user/other user");
    expect(await after(envScript("/c", `${user}.missing`), "1")).toBe("/c/npm ");
  });
});

describe("prepareToolCache", () => {
  // Windows は同時の置き換えを断ることがある。サンドボックスを掛けず、アプリはこの処理を通らないので飛ばす
  test.skipIf(process.platform === "win32")("重ねて呼んでも、同じ中身のファイルが 1 つできる", async () => {
    const t = tempToolCache();
    await Promise.all([1, 2, 3].map(() => prepareToolCache(t, "/u/env.sh")));
    expect(readFileSync(t.envFile, "utf8")).toBe(envScript(t.dir, "/u/env.sh"));
    expect(readdirSync(path.dirname(t.envFile))).toEqual(["agent-env.sh"]);
    expect(readdirSync(t.dir)).toEqual([]);
  });

  test("自分のファイルが渡っていたら、読み込ませない(終わらなくなる)", async () => {
    const t = tempToolCache();
    await prepareToolCache(t, t.envFile);
    expect(readFileSync(t.envFile, "utf8")).toBe(envScript(t.dir, ""));
  });

  test("相対パスの利用者のファイルは読み込ませない", async () => {
    const t = tempToolCache();
    await prepareToolCache(t, "env.sh");
    expect(readFileSync(t.envFile, "utf8")).toBe(envScript(t.dir, ""));
  });

  test.skipIf(process.platform === "win32")("置き場がリンクなら断る", async () => {
    const t = tempToolCache();
    const real = `${t.dir}-real`;
    mkdirSync(real);
    symlinkSync(real, t.dir);
    const err = await prepareToolCache(t, "").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(
      `いまの状態ではできません: エージェント用の道具のキャッシュを用意できません: ${t.dir} がフォルダではありません`,
    );
    expect(existsSync(t.envFile)).toBe(false);
  });

  test("置き場を作れなければ投げる", async () => {
    const file = path.join(tempDir(), "file");
    writeFileSync(file, "");
    const err = await prepareToolCache({ dir: path.join(file, "x"), envFile: `${file}.sh` }, "").catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConflictError);
    const { cause, message } = err as Error;
    expect(message).toBe(
      `いまの状態ではできません: エージェント用の道具のキャッシュを用意できません: ${(cause as Error).message}`,
    );
  });
});
