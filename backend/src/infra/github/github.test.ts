import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as outcome from "../../domain/outcome/outcome";
import { type CheckRow, check, ghRun, GitHub, reviewOf, stateOf } from "./github";
import { rejection, setenv, setup, tempDir } from "./helpers.test";

setup();

function appRepo(): outcome.Remote {
  return outcome.newRemote("github.com", "example", "app", true);
}

function name(raw: string): branch.Name {
  return branch.newName(raw);
}

// fake は gh の代わりに out を返し、渡った引数を args に残す。
function fake(out: string, args: { value?: readonly string[] }): GitHub {
  return new GitHub(async (a) => {
    args.value = a;
    return out;
  });
}

describe("TestPullRequests", () => {
  test("PullRequests", async () => {
    const out = readFileSync(path.join(import.meta.dir, "testdata", "pr-list.json"), "utf8");
    const args: { value?: readonly string[] } = {};
    const got = await fake(out, args).pullRequests(appRepo(), name("fix-login"));

    const want: outcome.PullRequest[] = [
      {
        number: 12,
        url: "https://github.com/example/app/pull/12",
        title: "fix: ログインできない不具合を直す",
        state: "open",
        review: "required",
        ci: "pending",
        createdAt: new Date(Date.UTC(2026, 11, 22, 14, 48, 0)),
      },
      {
        number: 11,
        url: "https://github.com/example/app/pull/11",
        title: "wip: ログイン画面を作り直す",
        state: "draft",
        review: "none",
        ci: "failure",
        createdAt: new Date(Date.UTC(2026, 11, 21, 9, 0, 0)),
      },
      {
        number: 9,
        url: "https://github.com/example/app/pull/9",
        title: "fix: ログインの文言を直す",
        state: "merged",
        review: "approved",
        ci: "none",
        createdAt: new Date(Date.UTC(2026, 11, 20, 9, 0, 0)),
      },
    ];
    expect(got).toEqual(want);
    expect(args.value).toEqual([
      "pr",
      "list",
      "-R",
      "github.com/example/app",
      "--head",
      "fix-login",
      "--state",
      "all",
      "--limit",
      "30",
      "--json",
      "number,url,title,state,isDraft,reviewDecision,isCrossRepository,createdAt,statusCheckRollup",
    ]);
  });
});

describe("TestPullRequestsBroken", () => {
  const pr = (fields: string) => `[{"number":1,"state":"OPEN","createdAt":"2026-12-22T14:48:00Z",${fields}}]`;
  const cases: [string, string][] = [
    ["JSON が途中で切れている", "{"],
    ["知らない state", `[{"number":1,"state":"LOCKED","createdAt":"2026-12-22T14:48:00Z"}]`],
    ["知らない種類のチェック", pr(`"statusCheckRollup":[{"__typename":"Unknown"}]`)],
    [
      "時刻として読めない startedAt",
      pr(`"statusCheckRollup":[{"__typename":"CheckRun","status":"QUEUED","startedAt":"yesterday"}]`),
    ],
  ];
  for (const [title, out] of cases) {
    test(title, async () => {
      const e = await rejection(fake(out, {}).pullRequests(appRepo(), name("fix-login")));
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(NotFoundError);
    });
  }
});

describe("TestReviewOf", () => {
  // ほかの値は TestPullRequests の見本で確かめる。
  const cases: [string, outcome.Review][] = [
    ["CHANGES_REQUESTED", "changes_requested"],
    ["SOMETHING_NEW", "none"],
  ];
  for (const [raw, want] of cases) {
    test(raw, () => {
      expect(reviewOf(raw)).toBe(want);
    });
  }
});

describe("TestCheckRow", () => {
  const started = new Date(Date.UTC(2026, 11, 22, 14, 48, 50));
  const run = (status: string, conclusion: string, startedAt: string): CheckRow => ({
    __typename: "CheckRun",
    name: "test",
    workflowName: "CI",
    status,
    conclusion,
    startedAt,
  });
  const status = (state: string): CheckRow => ({
    __typename: "StatusContext",
    context: "ci/build",
    state,
    startedAt: "2026-12-22T14:48:50Z",
  });
  const ran = (r: outcome.Result) => new outcome.Check({ name: "CI/test", result: r, startedAt: started });
  const reported = (r: outcome.Result) => new outcome.Check({ name: "ci/build", result: r, startedAt: started });
  const queued = new outcome.Check({ name: "CI/test", result: "pending" });
  const cases: [CheckRow, outcome.Check][] = [
    [run("COMPLETED", "NEUTRAL", "2026-12-22T14:48:50Z"), ran("success")],
    [run("COMPLETED", "SKIPPED", "2026-12-22T14:48:50Z"), ran("success")],
    [run("COMPLETED", "CANCELLED", "2026-12-22T14:48:50Z"), ran("failure")],
    [run("QUEUED", "", "0001-01-01T00:00:00Z"), queued],
    [run("QUEUED", "", ""), queued], // 項目が無いときも空文字になる
    [status("SUCCESS"), reported("success")],
    [status("PENDING"), reported("pending")],
    [status("EXPECTED"), reported("pending")],
    [status("ERROR"), reported("failure")],
  ];
  for (const [row, want] of cases) {
    test(JSON.stringify(row), () => {
      expect(check(row)).toEqual(want);
    });
  }
});

describe("TestStateOfClosed", () => {
  test("StateOfClosed", () => {
    // 閉じた PR は、下書きのまま閉じていても closed。
    expect(stateOf("CLOSED", true)).toBe("closed");
  });
});

// fakeGh は PATH を、script を中身にした偽の gh だけがある場所にする。sh のスクリプトで偽のコマンドを作るため、Windows では飛ばす。
function fakeGh(script: string): void {
  const dir = tempDir();
  writeFileSync(path.join(dir, "gh"), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  setenv("PATH", dir);
}

const unix = test.skipIf(process.platform === "win32");

describe("TestRunReportsStderr", () => {
  unix("RunReportsStderr", async () => {
    fakeGh(`echo "run gh auth login (GH_PROMPT_DISABLED=$GH_PROMPT_DISABLED)" >&2; exit 4`);
    const e = await rejection(new GitHub().pullRequests(appRepo(), name("fix-login")));
    expect(e).toBeInstanceOf(ConflictError);
    for (const want of ["gh auth login", "GH_PROMPT_DISABLED=1"]) {
      expect((e as Error).message).toContain(want);
    }
  });
});

describe("TestRunReportsTimeout", () => {
  unix("RunReportsTimeout", async () => {
    fakeGh("exec /bin/sleep 10");
    const e = await rejection(new GitHub().pullRequests(appRepo(), name("fix-login"), AbortSignal.timeout(200)));
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toContain("タイムアウト");
  });
});

describe("TestRunRetriesTimeout", () => {
  // 流すたびに ran に 1 行足す偽の gh。1 回目は止まり、2 回目からは then を流す。
  const stuckOnce = (then: string) => {
    const ran = path.join(tempDir(), "ran");
    fakeGh(`if [ -e "${ran}" ]; then echo x >> "${ran}"; ${then}; else echo x > "${ran}"; exec /bin/sleep 10; fi`);
    return () => readFileSync(ran, "utf8").trim().split("\n").length;
  };

  unix("止まった gh を打ち切り、やり直しの結果を返す", async () => {
    const runs = stuckOnce("echo '[]'");
    const got = await new GitHub(ghRun(500)).pullRequests(appRepo(), name("fix-login"));
    expect(got).toEqual([]);
    expect(runs()).toBe(2);
  });

  unix("やり直しても止まれば、2 回でやめて時間切れにする", async () => {
    const runs = stuckOnce("exec /bin/sleep 10");
    const e = await rejection(new GitHub(ghRun(500)).pullRequests(appRepo(), name("fix-login")));
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toBe("いまの状態ではできません: GitHub と通信できませんでした: タイムアウトしました");
    expect(runs()).toBe(2);
  });

  // gh が GitHub から応答を受け取れなかったときに出す文
  const dialError = `Post "https://api.github.com/graphql": dial tcp 192.0.2.1:443: connect: operation timed out`;

  unix("GitHub につながらなければ、やり直しの結果を返す", async () => {
    const ran = path.join(tempDir(), "ran");
    fakeGh(`if [ -e "${ran}" ]; then echo '[]'; else echo x > "${ran}"; echo '${dialError}' >&2; exit 1; fi`);
    const got = await new GitHub(ghRun(5000)).pullRequests(appRepo(), name("fix-login"));
    expect(got).toEqual([]);
  });

  unix("やり直してもつながらなければ、2 回でやめて gh の理由を残す", async () => {
    const ran = path.join(tempDir(), "ran");
    fakeGh(`echo x >> "${ran}"; echo '${dialError}' >&2; exit 1`);
    const e = await rejection(new GitHub(ghRun(5000)).pullRequests(appRepo(), name("fix-login")));
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toBe(`いまの状態ではできません: GitHub と通信できませんでした: ${dialError}`);
    expect(readFileSync(ran, "utf8")).toBe("x\nx\n");
  });

  unix("GitHub が応答した失敗は、やり直さない", async () => {
    const ran = path.join(tempDir(), "ran");
    fakeGh(`echo x >> "${ran}"; echo "HTTP 502" >&2; exit 1`);
    const e = await rejection(new GitHub(ghRun(5000)).pullRequests(appRepo(), name("fix-login")));
    expect((e as Error).message).toContain("HTTP 502");
    expect(readFileSync(ran, "utf8")).toBe("x\n");
  });
});

describe("Review Focus", () => {
  // 取り消し(時間切れでないもの)は ConflictError に包まず、取り消しのエラーで終わる。gh も止まる。
  unix("取り消すと gh を止め、取り消しのエラーで終わる", async () => {
    fakeGh("exec /bin/sleep 10");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const start = Date.now();
    const e = await rejection(new GitHub().pullRequests(appRepo(), name("fix-login"), ac.signal));
    expect(e).toBe(ac.signal.reason);
    expect(Date.now() - start).toBeLessThan(5000);
  });
});
