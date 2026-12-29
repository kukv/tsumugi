// 同じものが別の場所から見えるマウントの代わりに、リンクを使う。本物のマウントでは .github/scripts/test-wsl-check-real.sh が確かめる。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import { hiddenPlaces, parseMounts } from "./mounts";
import { removeTemps, tempDir } from "./testutil.test";

afterEach(removeTemps);

// mountinfo は、場所と種類、fs の中の元のフォルダ(省けば /)の組から mountinfo のファイルを作る。どれも同じ fs とする。
function mountinfo(...mounts: [point: string, type: string, root?: string][]): string {
  const file = path.join(tempDir(), "mountinfo");
  writeFileSync(file, mounts.map(([point, type, root = "/"]) => line(point, type, root)).join(""));
  return file;
}

function line(point: string, type: string, root = "/", device = "8:1"): string {
  return `36 29 ${device} ${root} ${point.replaceAll(" ", "\\040")} rw,relatime shared:1 - ${type} src rw\n`;
}

// under は、/ を別の fs にした mountinfo を作る。
function under(...mounts: Parameters<typeof mountinfo>): string {
  const file = mountinfo(...mounts);
  writeFileSync(file, line("/", "ext4", "/", "8:9") + readFileSync(file, "utf8"));
  return file;
}

describe("parseMounts", () => {
  // カーネルが逃がすのは空白・タブ・改行・\ などだけで、ほかはバイトのまま出す
  const names: [string, string, string][] = [
    ["逃がした空白と \\", String.raw`/mnt/a\040b\134040`, String.raw`/mnt/a b\040`],
    ["生の日本語", "/mnt/共有/絵文字😀", "/mnt/共有/絵文字😀"],
    ["日本語と逃がした空白", String.raw`/mnt/共有\040フォルダ`, "/mnt/共有 フォルダ"],
    ["逃がした日本語", String.raw`/mnt/\343\201\202`, "/mnt/あ"],
    ["先頭の BOM", "\uFEFF/mnt", "\uFEFF/mnt"],
  ];
  for (const [title, raw, want] of names) {
    test(`${title}を戻して読む`, () => {
      const text = Buffer.from(`36 35 98:0 ${raw} ${raw} rw master:1 - ext4 /dev/root rw\n`).toString("latin1");
      expect(parseMounts(text)).toEqual([{ device: "98:0", root: want, point: want, type: "ext4" }]);
    });
  }
});

describe.skipIf(process.platform === "win32")("hiddenPlaces", () => {
  // root/home/state/remote が鍵の置き場所
  function secretIn(root: string): string {
    const secret = path.join(root, "home", "state", "remote");
    mkdirSync(secret, { recursive: true });
    return secret;
  }

  // / の下から見える鍵のふだんのパス(macOS の /tmp はリンクなので、別の道に見える)を除いて返す
  async function places(secret: string, info: string): Promise<string[]> {
    const plain = realpathSync(secret).replace(/^\/private/, "");
    return (await hiddenPlaces([secret], undefined, info)).filter((p) => p !== plain);
  }

  test("同じものが見える別の場所を、途中のフォルダからのマウントでも見つける", async () => {
    const root = tempDir();
    const secret = secretIn(root);
    const mnt = tempDir();
    symlinkSync(path.join(root, "home"), path.join(mnt, "whole home"));
    symlinkSync(secret, path.join(mnt, "itself"));
    mkdirSync(path.join(mnt, "other", "state", "remote"), { recursive: true });
    const info = under(
      [path.join(mnt, "whole home"), "ext4"],
      [path.join(mnt, "itself"), "ext4"],
      [path.join(mnt, "other"), "ext4"],
      [path.join(mnt, "missing"), "ext4"],
    );
    expect(await places(secret, info)).toEqual([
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
    const info = under(
      [path.join(root, "home"), "ext4", "/srv/h"],
      [whole, "ext4"],
      [inner, "ext4", "/srv/h/state/remote/keys"],
    );
    expect(await places(secret, info)).toEqual([path.join(whole, "srv", "h", "state", "remote"), inner]);
  });

  // 名前の付いた場所に、行き先へのリンクを置く
  function linkTo(target: string): string {
    const at = path.join(tempDir(), "whole");
    symlinkSync(target, at);
    return at;
  }

  describe("/ の全体を見せるマウント", () => {
    test("全部を、マウントの場所ごと返す。鍵の置き場所が無くても探す", async () => {
      const [a, b] = [linkTo("/"), linkTo("/")];
      const info = mountinfo(["/", "ext4"], [a, "ext4"], [b, "ext4"]);
      expect(await hiddenPlaces([], undefined, info)).toEqual([a, b]);
    });

    test("/ が fs の途中のフォルダなら、その上から見せるマウントを返す", async () => {
      const whole = tempDir();
      symlinkSync("/", path.join(whole, "@"));
      const info = mountinfo(["/", "btrfs", "/@"], [whole, "btrfs"], [linkTo("/"), "btrfs", "/@/home"]);
      expect(await hiddenPlaces([], undefined, info)).toEqual([whole]);
    });

    test("別の fs と、上に別のものが重なって見えないものは返さない", async () => {
      const file = mountinfo(["/", "ext4"], [tempDir(), "ext4"]);
      writeFileSync(file, readFileSync(file, "utf8") + line(linkTo("/"), "ext4", "/", "8:2"));
      expect(await hiddenPlaces([], undefined, file)).toEqual([]);
    });

    test("/ と同じものかを確かめられなければ、返す", async () => {
      const missing = path.join(tempDir(), "missing");
      const loop = path.join(tempDir(), "loop");
      symlinkSync(loop, loop);
      const drive = tempDir();
      const info = mountinfo(["/", "ext4"], [missing, "ext4"], [loop, "ext4"], [drive, "知らない種類"]);
      expect(await hiddenPlaces([], undefined, info)).toEqual([missing, loop, drive]);
    });

    test("中に見える鍵の場所も、省かずに返す", async () => {
      const secret = secretIn(tempDir());
      const whole = linkTo("/");
      const got = await hiddenPlaces([secret], undefined, mountinfo(["/", "ext4"], [whole, "ext4"]));
      expect(got).toContain(whole);
      expect(got).toContain(path.join(whole, realpathSync(secret)));
    });

    test("日本語と空白を含む名前でも、その場所を返す", async () => {
      const whole = path.join(tempDir(), "全体 を見せる");
      symlinkSync("/", whole);
      expect(await hiddenPlaces([], undefined, mountinfo(["/", "ext4"], [whole, "ext4"]))).toEqual([whole]);
    });

    test("UTF-8 として読めない名前があれば、起動させない", async () => {
      for (const name of [Buffer.from([0x2f, 0x82, 0xa0]), Buffer.from(String.raw`/\202\240`)]) {
        const file = mountinfo(["/", "ext4"]);
        writeFileSync(
          file,
          Buffer.concat([readFileSync(file), Buffer.from("36 29 8:1 / "), name, Buffer.from(" rw - ext4 src rw\n")]),
        );
        const e = await hiddenPlaces([], undefined, file).catch((err: unknown) => err);
        expect(e).toBeInstanceOf(ConflictError);
        expect((e as Error).message).toBe(
          "いまの状態ではできません: サンドボックスで隠す場所が別のマウントから見えないかを確かめられないため、エージェントを起動できません: UTF-8 として読めない名前のマウントがあります",
        );
      }
    });

    test("一覧に / が無ければ、起動させない", async () => {
      const e = await hiddenPlaces([], undefined, mountinfo([tempDir(), "ext4"])).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toContain("に / のマウントがありません");
    });
  });

  // WSL から見た Windows のドライブは、版によって種類の名前が違う
  for (const type of ["9p", "drvfs", "virtiofs", "vfat", "fuseblk", "知らない種類"]) {
    test(`鍵が大文字と小文字を区別しない fs(${type})に見えるなら、そのマウントの全体を返す`, async () => {
      const root = tempDir();
      const secret = secretIn(root);
      const empty = tempDir();
      const info = under([root, type], [empty, type]);
      // 鍵の無いドライブは塞がない
      expect(await places(secret, info)).toEqual([root]);
    });
  }

  test("番号が違って見えても、親と自分の名前がそろっていれば、同じものとみなす", async () => {
    const secret = secretIn(tempDir());
    const drive = tempDir();
    mkdirSync(path.join(drive, "state", "remote"), { recursive: true });
    const nameOnly = tempDir();
    mkdirSync(path.join(nameOnly, "remote"));
    const info = under([drive, "9p"], [nameOnly, "9p"]);
    expect(await places(secret, info)).toEqual([drive]);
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
