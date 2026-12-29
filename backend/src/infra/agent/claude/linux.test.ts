// bwrap と socat の代わりに、一時ディレクトリに置いた偽のコマンドを使う。
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import { prepareLinuxSandbox } from "./linux";
import { removeTemps, tempDir } from "./testutil.test";

const savedPath = process.env["PATH"];
afterEach(() => {
  process.env["PATH"] = savedPath;
  removeTemps();
});

// PATH を、fakes のコマンドだけがあるディレクトリにする。
function onlyCommands(fakes: Record<string, string>): void {
  const dir = tempDir();
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  }
  process.env["PATH"] = dir;
}

async function failure(): Promise<unknown> {
  return prepareLinuxSandbox([], []).then(
    () => undefined,
    (e: unknown) => e,
  );
}

describe.skipIf(process.platform === "win32")("prepareLinuxSandbox", () => {
  test("道具が無ければ、無いものと入れ方を出す", async () => {
    onlyCommands({ socat: "exit 0" });
    const e = await failure();
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toBe(
      new ConflictError(
        "サンドボックスに必要な bubblewrap が見つからないため、エージェントを起動できません。ターミナルで `sudo apt-get install bubblewrap socat` を実行してから、やり直してください（Ubuntu と Debian の場合）。",
      ).message,
    );
    onlyCommands({});
    expect(((await failure()) as Error).message).toContain("bubblewrap と socat が見つからない");
  });

  test("bwrap が動かなければ、その理由を出す", async () => {
    onlyCommands({ socat: "exit 0", bwrap: "echo 'setting up uid map: Permission denied' >&2; exit 1" });
    const e = await failure();
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toEndWith("確認してください: setting up uid map: Permission denied");
  });

  test("動けば、読ませない場所とキャッシュのフォルダを本人だけが読める形で作り、鍵の見える別の場所を返す", async () => {
    onlyCommands({ socat: "exit 0", bwrap: "exit 0" });
    const root = tempDir();
    const secret = path.join(root, "state", "remote");
    const cache = path.join(root, "cache", "pnpm");
    const alias = path.join(root, "alias");
    symlinkSync(path.join(root, "state"), alias);
    const info = path.join(root, "mountinfo");
    writeFileSync(info, `29 1 98:1 / / rw - ext4 /dev/root rw\n36 35 98:0 / ${alias} rw - ext4 /dev/root rw\n`);
    const prepare = () => prepareLinuxSandbox([cache], [secret], undefined, info);
    expect(await prepare()).toContain(path.join(alias, "remote"));
    expect(statSync(secret).mode & 0o777).toBe(0o700);
    expect(existsSync(cache)).toBe(true);
    // もうあってもよい
    await prepare();
  });

  test("取り消しは signal.reason で投げる", async () => {
    onlyCommands({ socat: "exit 0", bwrap: "exit 0" });
    const reason = new Error("取り消し");
    await expect(prepareLinuxSandbox([], [], AbortSignal.abort(reason))).rejects.toBe(reason);
  });
});
