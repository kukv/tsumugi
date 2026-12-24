import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import path from "node:path";
import type * as appsettings from "../app/settings/repository";
import * as settingsService from "../app/settings/service";
import { FetchFailedError, NeedBaseError } from "../app/task/service";
import * as branch from "../domain/branch/branch";
import { ConflictError, NotFoundError, quote, ValidationError } from "../domain/errors";
import * as repo from "../domain/repo/repo";
import * as settings from "../domain/settings/settings";
import * as fspathtest from "../fspathtest/fspathtest";
import type { ApiErrorBody } from "../rpc/schema";
import { errorMarshaler, marshalError } from "./errors";

// 予期しないエラーはログに出すので、テストの出力を汚さないように止めて、中身を確かめられるようにする
let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  logged.mockRestore();
});

describe("TestMarshalError", () => {
  const develop = branch.newName("develop");
  const trunk = branch.newName("trunk");
  const tests: {
    name: string;
    err: unknown;
    wantCode: ApiErrorBody["code"];
    wantMessage?: string; // 完全一致で確かめる固定文言
    wantContains?: string; // 理由を出すときに含まれるべき文字列
    wantCandidates?: string[];
  }[] = [
    {
      name: "validation",
      err: new ValidationError(`ブランチ名 ${quote("a..b")} は使えません`),
      wantCode: "validation",
      wantContains: "ブランチ名",
    },
    {
      name: "conflict",
      err: new ConflictError("同じ名前のブランチがすでにあります"),
      wantCode: "conflict",
      wantContains: "同じ名前のブランチがすでにあります",
    },
    { name: "not found", err: new NotFoundError("task 123"), wantCode: "not_found", wantMessage: "見つかりません" },
    {
      name: "need base",
      err: (() => {
        const nb = new NeedBaseError(repo.zeroPath, [develop, trunk]);
        return new Error(`作れません: ${nb.message}`, { cause: nb });
      })(),
      wantCode: "need_base",
      wantContains: "デフォルトブランチを選んでください",
      wantCandidates: ["develop", "trunk"],
    },
    {
      name: "need base without candidates",
      err: new NeedBaseError(repo.zeroPath, []),
      wantCode: "need_base",
      wantContains: "デフォルトブランチを選んでください",
      wantCandidates: [],
    },
    {
      name: "internal",
      err: new Error("x: /Users/someone/secret"),
      wantCode: "internal",
      wantMessage: "予期しないエラーが起きました",
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      const got = marshalError(tt.err, []);
      expect(got.code).toBe(tt.wantCode);
      if (tt.wantMessage !== undefined) expect(got.message).toBe(tt.wantMessage);
      if (tt.wantContains !== undefined) expect(got.message).toContain(tt.wantContains);
      if (tt.wantCode === "internal") {
        expect(JSON.stringify(got)).not.toContain("secret");
        // 原因はログにだけ出す
        expect(logged).toHaveBeenCalledWith("予期しないエラー", { err: "x: /Users/someone/secret" });
      }
      if (tt.wantCandidates === undefined) {
        expect(got.candidates).toBeUndefined();
      } else {
        expect(got.candidates).toEqual(tt.wantCandidates);
      }
    });
  }
});

// TestMarshalErrorMessagesAreJapanese は、domain と app の実際のエラーが日本語の文言で画面に届くことを確かめる。
describe("TestMarshalErrorMessagesAreJapanese", () => {
  const branchErr = (() => {
    try {
      branch.newName("a..b");
    } catch (e) {
      return e;
    }
    throw new Error("a..b が通りました");
  })();
  const tests: { name: string; err: unknown; want: string }[] = [
    { name: "ブランチ名", err: branchErr, want: `入力が正しくありません: ブランチ名 "a..b" は使えません（「..」を含んでいます）` },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      expect(marshalError(tt.err, []).message).toBe(tt.want);
    });
  }
});

describe("TestMarshalErrorFetchFailed", () => {
  test("MarshalErrorFetchFailed", () => {
    const a = repo.newPath(fspathtest.path("/ghq/github.com/kukv/br-cluster"));
    const b = repo.newPath(fspathtest.path("/ghq/github.com/bright-room/zitadel-tf"));
    const ff = new FetchFailedError([a, b], [new Error("timeout"), new Error("denied")]);
    const got = marshalError(new Error(`作れません: ${ff.message}`, { cause: ff }), []);
    expect(got.code).toBe("fetch_failed");
    expect(got.repos).toEqual([
      fspathtest.path("/ghq/github.com/kukv/br-cluster"),
      fspathtest.path("/ghq/github.com/bright-room/zitadel-tf"),
    ]);
    // 理由は repos と同じ順。画面は文を読み解かずにリポごとの理由を出す
    expect(got.reasons).toEqual(["timeout", "denied"]);
    for (const cause of ["timeout", "denied"]) {
      expect(got.message).toContain(cause);
    }
  });
});

describe("TestMarshalErrorFetchFailedReasonsNotNull", () => {
  test("MarshalErrorFetchFailedReasonsNotNull", () => {
    expect(JSON.stringify(marshalError(new FetchFailedError([], []), []))).toContain(`"reasons":[]`);
  });
});

// need_base の repo は置き場所からの見出し、repoPath は選んだリポと突き合わせる本体の絶対パス
describe("TestMarshalErrorNeedBaseCarriesRepo", () => {
  test("MarshalErrorNeedBaseCarriesRepo", () => {
    const r = repo.newPath(fspathtest.path("/ghq/github.com/kukv/br-cluster"));
    const got = marshalError(new NeedBaseError(r, []), [fspathtest.abs("/ghq")]);
    expect(got.code).toBe("need_base");
    expect(got.repo).toBe(path.join("ghq", "github.com", "kukv", "br-cluster"));
    expect(got.repoPath).toBe(fspathtest.path("/ghq/github.com/kukv/br-cluster"));
  });
});

// Go の settings_test.go の settingsRepository。保存したものをそのまま返す。err があれば読むときに投げる
class FakeSettingsRepository implements appsettings.Repository {
  saved = new settings.Settings({ locations: settings.zeroLocations });
  err: unknown = undefined;

  load(): Promise<settings.Settings> {
    if (this.err !== undefined) return Promise.reject(this.err);
    return Promise.resolve(this.saved);
  }

  save(s: settings.Settings): Promise<void> {
    this.saved = s;
    return Promise.resolve();
  }
}

const noDirs = { ensureDir: () => Promise.resolve() };

// 画面に返す関数は、呼ばれるたびに今の設定の置き場所で見出しを作る
describe("TestErrorMarshalerUsesCurrentRoots", () => {
  test("ErrorMarshalerUsesCurrentRoots", async () => {
    const st = new FakeSettingsRepository();
    const marshal = errorMarshaler(new settingsService.Service({ r: st, d: noDirs }));
    const err = new NeedBaseError(repo.newPath(fspathtest.path("/ghq/github.com/kukv/br-cluster")), []);
    // 置き場所が無いときは絶対パス
    expect((await marshal(err)).repo).toBe(fspathtest.path("/ghq/github.com/kukv/br-cluster"));
    st.saved = new settings.Settings({
      locations: { repoRoots: [fspathtest.abs("/ghq/github.com")], workspaceRoot: fspathtest.abs("/ws") },
    });
    expect((await marshal(err)).repo).toBe(path.join("github.com", "kukv", "br-cluster"));

    // 設定を読めなければ、ログに残して絶対パスにする(投げない)
    st.err = new Error("壊れています");
    expect((await marshal(err)).repo).toBe(fspathtest.path("/ghq/github.com/kukv/br-cluster"));
    expect(logged).toHaveBeenCalledWith("エラーの見出しに使う設定を読めません", { err: "壊れています" });
  });
});

// Go に無いテスト(Go の errors.As は errors.Join の中も見る。Electrobun の受け手は何が投げられても結果の型で返す)。
describe("marshalError", () => {
  test("束ねたエラーの中の NeedBaseError も need_base にする", () => {
    const nb = new NeedBaseError(repo.newPath(fspathtest.path("/ghq/r")), [branch.newName("develop")]);
    const joined = new AggregateError([new Error("片づけに失敗"), nb], "x");
    const got = marshalError(new Error("作れません", { cause: joined }), []);
    expect(got).toMatchObject({ code: "need_base", repoPath: fspathtest.path("/ghq/r"), candidates: ["develop"] });
  });

  test("NeedBaseError と FetchFailedError は conflict より先に見る", () => {
    const joined = new AggregateError([new ConflictError("先"), new FetchFailedError([], [])], "x");
    expect(marshalError(joined, []).code).toBe("fetch_failed");
  });

  test("Error でない値も internal にして投げない", () => {
    for (const v of ["文字列", undefined, null, 42, Object.create(null)]) {
      expect(marshalError(v, [])).toEqual({ code: "internal", message: "予期しないエラーが起きました" });
    }
  });
});
