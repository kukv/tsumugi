// 同じものが別の場所から見えるマウントの代わりに、リンクを使う。本物のマウントでは .github/scripts/test-wsl-check-real.sh が確かめる。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import { hiddenPlaces, parseMounts } from "./mounts";
import { removeTemps, tempDir } from "./testutil.test";

afterEach(removeTemps);

// mountinfo は、場所と種類、fs の中の元のフォルダ(省けば /)の組から mountinfo のファイルを作る。どれも同じ fs とする。
function mountinfo(...mounts: [point: string, type: string, root?: string][]): string {
  const file = path.join(tempDir(), "mountinfo");
  const lines = mounts.map(
    ([point, type, root = "/"], i) =>
      `${i + 30} 29 8:1 ${root} ${point.replaceAll(" ", "\\040")} rw,relatime shared:1 - ${type} src rw\n`,
  );
  writeFileSync(file, lines.join(""));
  return file;
}

test("mountinfo から、逃がした空白と日本語を戻して読む", () => {
  const line = "36 35 98:0 /mnt1 /mnt/a\\040b/\\343\\201\\202 rw master:1 - ext4 /dev/root rw\n";
  expect(parseMounts(line)).toEqual([{ device: "98:0", root: "/mnt1", point: "/mnt/a b/あ", type: "ext4" }]);
});

describe.skipIf(process.platform === "win32")("hiddenPlaces", () => {
  // root/home/state/remote が鍵の置き場所
  function secretIn(root: string): string {
    const secret = path.join(root, "home", "state", "remote");
    mkdirSync(secret, { recursive: true });
    return secret;
  }

  test("同じものが見える別の場所を、途中のフォルダからのマウントでも見つける", async () => {
    const root = tempDir();
    const secret = secretIn(root);
    const mnt = tempDir();
    symlinkSync(path.join(root, "home"), path.join(mnt, "whole home"));
    symlinkSync(secret, path.join(mnt, "itself"));
    mkdirSync(path.join(mnt, "other", "state", "remote"), { recursive: true });
    const info = mountinfo(
      [path.join(mnt, "whole home"), "ext4"],
      [path.join(mnt, "itself"), "ext4"],
      [path.join(mnt, "other"), "ext4"],
      [path.join(mnt, "missing"), "ext4"],
    );
    expect(await hiddenPlaces([secret], undefined, info)).toEqual([
      path.join(mnt, "whole home", "state", "remote"),
      path.join(mnt, "itself"),
    ]);
  });

  test("名前の違うフォルダからのマウントでも、fs の中での位置から見つける", async () => {
    const root = realpathSync(tempDir());
    const secret = secretIn(root);
    // /srv/h を home にマウントした fs の全体が、別の場所 whole にも見える
    const whole = tempDir();
    mkdirSync(path.join(whole, "srv"));
    symlinkSync(path.join(root, "home"), path.join(whole, "srv", "h"));
    // 鍵の置き場所の中だけを、別の名前でマウントしたもの
    const inner = path.join(tempDir(), "inner");
    mkdirSync(path.join(secret, "keys"));
    symlinkSync(path.join(secret, "keys"), inner);
    const info = mountinfo(
      [path.join(root, "home"), "ext4", "/srv/h"],
      [whole, "ext4"],
      [inner, "ext4", "/srv/h/state/remote/keys"],
    );
    expect(await hiddenPlaces([secret], undefined, info)).toEqual([
      path.join(whole, "srv", "h", "state", "remote"),
      inner,
    ]);
  });

  // WSL から見た Windows のドライブは、版によって種類の名前が違う
  for (const type of ["9p", "drvfs", "virtiofs", "vfat", "fuseblk", "知らない種類"]) {
    test(`鍵が大文字と小文字を区別しない fs(${type})に見えるなら、そのマウントの全体を返す`, async () => {
      const root = tempDir();
      const secret = secretIn(root);
      const empty = tempDir();
      const info = mountinfo([root, type], [empty, type]);
      // 鍵の無いドライブは塞がない
      expect(await hiddenPlaces([secret], undefined, info)).toEqual([root]);
    });
  }

  test("番号が違って見えても、親と自分の名前がそろっていれば、同じものとみなす", async () => {
    const secret = secretIn(tempDir());
    const drive = tempDir();
    mkdirSync(path.join(drive, "state", "remote"), { recursive: true });
    const nameOnly = tempDir();
    mkdirSync(path.join(nameOnly, "remote"));
    const info = mountinfo([drive, "9p"], [nameOnly, "9p"]);
    expect(await hiddenPlaces([secret], undefined, info)).toEqual([drive]);
  });

  test("/ が大文字と小文字を区別しない fs なら、起動させない", async () => {
    const secret = secretIn(tempDir());
    await expect(hiddenPlaces([secret], undefined, mountinfo(["/", "9p"]))).rejects.toBeInstanceOf(ConflictError);
  });

  test("一覧を読めないか、空か、鍵の置き場所が無ければ、起動させない", async () => {
    const secret = secretIn(tempDir());
    for (const [s, info] of [
      [secret, path.join(tempDir(), "missing")],
      [secret, mountinfo()],
      [path.join(secret, "missing"), mountinfo(["/", "ext4"])],
    ] as const) {
      await expect(hiddenPlaces([s], undefined, info)).rejects.toBeInstanceOf(ConflictError);
    }
  });

  test("取り消しは signal.reason で投げる", async () => {
    const reason = new Error("取り消し");
    await expect(hiddenPlaces([secretIn(tempDir())], AbortSignal.abort(reason), mountinfo())).rejects.toBe(reason);
  });
});
