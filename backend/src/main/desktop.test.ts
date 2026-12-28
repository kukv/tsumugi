import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { ConflictError, NotFoundError, ValidationError } from "../domain/errors";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import { Desktop, desktopHandlers } from "./desktop";
import { errorMarshaler } from "./errors";
import { newEnv, stopLive } from "./helpers.test";

afterEach(stopLive);

function alpha(): workspace.Workspace {
  return workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
}

describe("openPolicy", () => {
  test("用意した方針ファイルのパスを openPath に渡す", async () => {
    const e = newEnv([alpha()], [], []);
    await e.desktop.openPolicy("alpha");
    const want = fspathtest.abs("/ws/alpha").join(workspace.policy.fileName);
    expect(e.openedPaths).toEqual([want.toString()]);
    expect(e.wsDirs.policies.get(want.toString())).toBe(workspace.policy.strictTemplate);
  });

  test("開けなければ ConflictError", async () => {
    const { desktopDeps } = newEnv([alpha()], [], []);
    const d = new Desktop({ ...desktopDeps, openPath: () => false });
    const err = await d.openPolicy("alpha").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("いまの状態ではできません: 方針ファイルを開けません");
  });

  test("居ない名前は NotFoundError で、開かない", async () => {
    const e = newEnv([], [], []);
    await expect(e.desktop.openPolicy("nope")).rejects.toBeInstanceOf(NotFoundError);
    expect(e.openedPaths).toEqual([]);
  });
});

// Electrobun のダイアログは Deps で受ける
describe("PickFolder", () => {
  test("選んだフォルダを返す", async () => {
    const e = newEnv([], [], []);
    e.picked.push(fspathtest.path("/src"));
    expect(await e.desktop.pickFolder()).toBe(fspathtest.path("/src"));
  });

  test("取り消したら空", async () => {
    const e = newEnv([], [], []);
    expect(await e.desktop.pickFolder()).toBe("");
  });
});

// http と https だけを通す
describe("OpenUrl", () => {
  for (const url of ["https://github.com/kukv/tsumugi/pull/1", "http://localhost:3000/"]) {
    test(`${url} は開く`, async () => {
      const e = newEnv([], [], []);
      await e.desktop.openUrl(url);
      expect(e.opened).toEqual([url]);
    });
  }

  test("確かめた形(URL の href)で開く", async () => {
    const e = newEnv([], [], []);
    await e.desktop.openUrl("HTTPS://GitHub.com/kukv/a b");
    expect(e.opened).toEqual(["https://github.com/kukv/a%20b"]);
  });

  test("開けなければ、入力の誤りでないエラーを投げる", async () => {
    const { desktopDeps } = newEnv([], [], []);
    const d = new Desktop({ ...desktopDeps, openExternal: () => false });
    const err = await d.openUrl("https://github.com/").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe('URL "https://github.com/" を開けませんでした');
  });

  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "x-apple.systempreferences:", "github.com", ""]) {
    test(`${JSON.stringify(url)} は入力の誤りで、開かない`, async () => {
      const e = newEnv([], [], []);
      await expect(e.desktop.openUrl(url)).rejects.toBeInstanceOf(ValidationError);
      expect(e.opened).toEqual([]);
    });
  }
});

describe("desktopHandlers", () => {
  test("終わり始めたら conflict で断り、URL を開かない", async () => {
    const e = newEnv([], [], []);
    let closing = false;
    const h = desktopHandlers(e.desktop, errorMarshaler(e.deps.settings), () => closing);
    closing = true;
    expect(await h.openUrl({ url: "https://github.com/" })).toEqual({
      ok: false,
      error: { code: "conflict", message: "アプリを終了しています" },
    });
    expect(e.opened).toEqual([]);
  });

  test("文字列が投げられても internal を返す", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { desktopDeps, deps } = newEnv([], [], []);
      const d = new Desktop({ ...desktopDeps, pickFolder: () => Promise.reject("取り消せません") });
      expect(await desktopHandlers(d, errorMarshaler(deps.settings)).pickFolder(undefined)).toEqual({
        ok: false,
        error: { code: "internal", message: "予期しないエラーが起きました" },
      });
    } finally {
      logged.mockRestore();
    }
  });
});
