import { describe, expect, test } from "bun:test";
import { quote } from "../errors";
import * as guard from "./guard";

const identity = (p: string) => p;

// 書かなかったフィールドをゼロ値で埋める
function request(r: Partial<guard.Request>): guard.Request {
  return { tool: "", path: "", command: "", cwd: "", detached: false, unapproved: false, ...r };
}

function scope(s: Partial<guard.Scope>): guard.Scope {
  return { worktree: "", taskDir: "", ...s };
}

const editTools = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

describe("TestDecideEditPaths", () => {
  const wt = "/w/task/repo";
  const tests: { name: string; path: string; cwd: string; wantDeny: boolean }[] = [
    { name: "worktree 内", path: wt + "/a/b.go", cwd: wt, wantDeny: false },
    { name: "相対パスは Cwd 基準", path: "x.go", cwd: wt, wantDeny: false },
    { name: "../ で外へ出る", path: "../other/x.go", cwd: wt, wantDeny: true },
    { name: "前方一致の罠", path: wt + "-2/x.go", cwd: wt, wantDeny: true },
    { name: "worktree 自身", path: wt, cwd: wt, wantDeny: false },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      for (const tool of editTools) {
        const d = guard.decide(request({ tool, path: tt.path, cwd: tt.cwd }), scope({ worktree: wt }), identity);
        expect(d.deny).toBe(tt.wantDeny);
        if (tt.wantDeny) {
          expect(d.reason).toBe("tsumugi: 担当の worktree（" + wt + "）の外のファイルは編集できません。");
        }
      }
    });
  }
});

describe("TestDecideBash", () => {
  const tests: { command: string; wantDeny: boolean }[] = [
    { command: "git worktree add ../x", wantDeny: true },
    { command: "git switch main", wantDeny: true },
    { command: "git -C . checkout main", wantDeny: true },
    { command: "cd x && git checkout -b y", wantDeny: true },
    { command: "git status", wantDeny: false },
    { command: "git checkout -- a.go", wantDeny: false },
    { command: "git commit -m 'switch to x'", wantDeny: false },
    { command: "echo git switch", wantDeny: false },
    { command: "git push", wantDeny: false },
    { command: "git checkout main --", wantDeny: true },
    { command: "(git switch x)", wantDeny: true },
    { command: "true & git checkout y", wantDeny: true },
    { command: "echo $(git switch z)", wantDeny: true },
    { command: "echo `git switch z`", wantDeny: true },
    { command: "{ git switch z; }", wantDeny: true },
    { command: "FOO=1 git switch a", wantDeny: true },
    { command: "A+=1 git worktree add ../zz", wantDeny: true },
    { command: "A+=1 git switch -c y", wantDeny: true },
    { command: "/usr/bin/git switch a", wantDeny: true },
    { command: "env git switch a", wantDeny: true },
    { command: "sudo git switch a", wantDeny: true },
    { command: "nohup git switch a", wantDeny: true },
    { command: "git --work-tree . switch a", wantDeny: true },
    { command: "git --git-dir .git checkout main", wantDeny: true },
    { command: "git --git-dir=.git switch a", wantDeny: true },
    { command: "git checkout main -- a.go", wantDeny: false },
    { command: "git -C sub status", wantDeny: false },
    { command: "FOO=1 git status", wantDeny: false },
    { command: "cd x && git log --oneline", wantDeny: false },
  ];
  for (const tt of tests) {
    test(tt.command, () => {
      const d = guard.decide(
        request({ tool: "Bash", command: tt.command, cwd: "/w" }),
        scope({ worktree: "/w" }),
        identity,
      );
      expect(d.deny).toBe(tt.wantDeny);
      if (tt.wantDeny) {
        expect(d.reason).toBe(
          "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。",
        );
      }
    });
  }
});

describe("TestDecideEditEmptyPath", () => {
  test("DecideEditEmptyPath", () => {
    for (const tool of editTools) {
      const d = guard.decide(request({ tool, path: "", cwd: "/w" }), scope({ worktree: "/w" }), identity);
      expect(d).toEqual({ deny: true, reason: "tsumugi: 編集するファイルのパスが分かりません。" });
    }
  });
});

describe("TestDecideOtherTools", () => {
  test("DecideOtherTools", () => {
    for (const tool of ["Read", "Grep"]) {
      const d = guard.decide(request({ tool, path: "/etc/passwd", cwd: "/w" }), scope({ worktree: "/w" }), identity);
      expect(d.deny).toBe(false);
    }
  });
});

describe("TestDecideSiblingWorktree", () => {
  const taskDir = "/ws/a/tasks/x";
  const wt = taskDir + "/aurora";
  const reason = "tsumugi: 同じタスクのほかの worktree には触れません。";
  const tests: { name: string; command: string; wantDeny: boolean }[] = [
    { name: "ほかの worktree", command: "cat " + taskDir + "/warden-tf/main.tf", wantDeny: true },
    { name: "自分の worktree", command: "cat " + wt + "/a.go", wantDeny: false },
    { name: "前方一致で取り違えない", command: "ls " + taskDir + "/aurora-2", wantDeny: true },
    { name: "自分の worktree そのもの", command: "ls " + wt + " && git status", wantDeny: false },
    { name: "自分とほかの両方", command: "cat " + wt + "/a.go " + taskDir + "/warden-tf/main.tf", wantDeny: true },
    { name: "引用符の中", command: 'cat "' + taskDir + '/warden-tf/main.tf"', wantDeny: true },
    {
      name: "オプションの値",
      command: "git diff --no-index a.go --output=" + taskDir + "/warden-tf/x",
      wantDeny: true,
    },
    { name: "自分の worktree から .. で出る", command: "cat " + wt + "/../warden-tf/main.tf", wantDeny: true },
    { name: "タスクのディレクトリそのもの", command: "ls " + taskDir + "/", wantDeny: false },
    { name: "タスクの外", command: "cat /ws/a/tasks/x-2/warden-tf/main.tf", wantDeny: false },
    { name: "自分の worktree の後ろに :", command: "docker run -v " + wt + ":/app img", wantDeny: false },
    {
      name: "自分の worktree の後ろに ,",
      command: "docker run --mount type=bind,source=" + wt + ",target=/app img",
      wantDeny: false,
    },
    { name: "自分の worktree の後ろに =", command: "tool --map " + wt + "=/app", wantDeny: false },
    { name: "ほかの worktree の後ろに :", command: "docker run -v " + taskDir + "/warden-tf:/app img", wantDeny: true },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      const d = guard.decide(
        request({ tool: "Bash", command: tt.command, cwd: wt }),
        scope({ worktree: wt, taskDir }),
        identity,
      );
      expect(d.deny).toBe(tt.wantDeny);
      if (tt.wantDeny) {
        expect(d.reason).toBe(reason);
      }
    });
  }

  test("taskDir に空白があっても見る", () => {
    const spaced = "/ws/My Project/tasks/x";
    const own = spaced + "/aurora";
    const cases = new Map<string, boolean>([
      ['cat "' + spaced + '/warden-tf/main.tf"', true],
      ['cat "' + spaced + '/aurora/a.go"', false],
    ]);
    for (const [cmd, wantDeny] of cases) {
      const d = guard.decide(
        request({ tool: "Bash", command: cmd, cwd: own }),
        scope({ worktree: own, taskDir: spaced }),
        identity,
      );
      expect(d).toEqual({ deny: wantDeny, reason: wantDeny ? reason : "" });
    }
  });
  test("taskDir がゼロ値なら判定しない", () => {
    const d = guard.decide(
      request({ tool: "Bash", command: "cat " + taskDir + "/warden-tf/main.tf", cwd: wt }),
      scope({ worktree: wt }),
      identity,
    );
    expect(d.deny).toBe(false);
  });
  test("ブランチの切り替えは前と同じ理由で拒否", () => {
    const d = guard.decide(
      request({ tool: "Bash", command: "git switch main", cwd: wt }),
      scope({ worktree: wt, taskDir }),
      identity,
    );
    expect(d).toEqual({
      deny: true,
      reason: "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。",
    });
  });
});

describe("TestDecideDetached", () => {
  const taskDir = "/ws/a/tasks/x";
  const wt = taskDir + "/aurora";
  const noBranch =
    "tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。";
  const outside = "tsumugi: 担当の worktree（" + wt + "）の外のファイルは編集できません。";
  const noPath = "tsumugi: 編集するファイルのパスが分かりません。";
  const switches = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。";
  const sibling = "tsumugi: 同じタスクのほかの worktree には触れません。";
  const edit = (tool: string, path: string) => request({ tool, path, cwd: wt });
  const bash = (command: string) => request({ tool: "Bash", command, cwd: wt });
  // 理由が空なら止めない
  const tests: { name: string; request: guard.Request; wantDetached: string; wantBranch: string }[] = [
    { name: "中への Edit", request: edit("Edit", wt + "/a.go"), wantDetached: noBranch, wantBranch: "" },
    { name: "中への Write", request: edit("Write", wt + "/a.go"), wantDetached: noBranch, wantBranch: "" },
    { name: "中への MultiEdit", request: edit("MultiEdit", wt + "/a.go"), wantDetached: noBranch, wantBranch: "" },
    {
      name: "中への NotebookEdit",
      request: edit("NotebookEdit", wt + "/a.ipynb"),
      wantDetached: noBranch,
      wantBranch: "",
    },
    { name: "外への Edit", request: edit("Edit", "/etc/hosts"), wantDetached: outside, wantBranch: outside },
    { name: "パスの無い Edit", request: edit("Edit", ""), wantDetached: noPath, wantBranch: noPath },
    { name: "中の Read", request: edit("Read", wt + "/a.go"), wantDetached: "", wantBranch: "" },

    { name: "commit", request: bash("git commit -m x"), wantDetached: noBranch, wantBranch: "" },
    {
      name: "add のあとの commit",
      request: bash("git add . && git commit -m x"),
      wantDetached: noBranch,
      wantBranch: "",
    },
    { name: "merge", request: bash("git -C . merge y"), wantDetached: noBranch, wantBranch: "" },
    { name: "cherry-pick", request: bash("git cherry-pick a"), wantDetached: noBranch, wantBranch: "" },
    { name: "revert", request: bash("git revert a"), wantDetached: noBranch, wantBranch: "" },
    { name: "am", request: bash("git am p"), wantDetached: noBranch, wantBranch: "" },
    { name: "merge --abort", request: bash("git merge --abort"), wantDetached: "", wantBranch: "" },
    { name: "merge --quit", request: bash("git merge --quit"), wantDetached: "", wantBranch: "" },
    { name: "cherry-pick --abort", request: bash("git cherry-pick --abort"), wantDetached: "", wantBranch: "" },
    { name: "cherry-pick --quit", request: bash("git -C . cherry-pick --quit 2>&1"), wantDetached: "", wantBranch: "" },
    { name: "revert --abort", request: bash("git revert --abort"), wantDetached: "", wantBranch: "" },
    { name: "revert --quit", request: bash("git revert --quit"), wantDetached: "", wantBranch: "" },
    { name: "am --abort", request: bash("git am --abort"), wantDetached: "", wantBranch: "" },
    { name: "am --quit", request: bash("git am --quit"), wantDetached: "", wantBranch: "" },
    { name: "merge --continue", request: bash("git merge --continue"), wantDetached: noBranch, wantBranch: "" },
    {
      name: "cherry-pick --continue",
      request: bash("git cherry-pick --continue"),
      wantDetached: noBranch,
      wantBranch: "",
    },
    { name: "revert --continue", request: bash("git revert --continue"), wantDetached: noBranch, wantBranch: "" },
    { name: "am --continue", request: bash("git am --continue"), wantDetached: noBranch, wantBranch: "" },
    { name: "--abort が値の merge", request: bash("git merge -m --abort y"), wantDetached: noBranch, wantBranch: "" },
    {
      name: "--abort に似た引数の merge",
      request: bash("git merge --abort-x"),
      wantDetached: noBranch,
      wantBranch: "",
    },
    { name: "commit --abort", request: bash("git commit --abort"), wantDetached: noBranch, wantBranch: "" },
    {
      name: "merge --abort のあとの commit",
      request: bash("git merge --abort && git commit -m x"),
      wantDetached: noBranch,
      wantBranch: "",
    },

    { name: "switch -c", request: bash("git switch -c x"), wantDetached: noBranch, wantBranch: switches },
    { name: "checkout -b", request: bash("git checkout -b x"), wantDetached: noBranch, wantBranch: switches },
    { name: "worktree", request: bash("git worktree add ../x"), wantDetached: switches, wantBranch: switches },
    {
      name: "ほかの worktree での commit",
      request: bash("git -C " + taskDir + "/warden-tf commit -m x"),
      wantDetached: sibling,
      wantBranch: sibling,
    },

    { name: "status", request: bash("git status"), wantDetached: "", wantBranch: "" },
    { name: "log --grep commit", request: bash("git log --grep commit"), wantDetached: "", wantBranch: "" },
    { name: "diff", request: bash("git diff"), wantDetached: "", wantBranch: "" },
    { name: "fetch", request: bash("git fetch"), wantDetached: "", wantBranch: "" },
    { name: "ファイルを戻す checkout", request: bash("git checkout -- a.go"), wantDetached: "", wantBranch: "" },
    { name: "git でないコマンド", request: bash("go test ./..."), wantDetached: "", wantBranch: "" },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      const cases = new Map<boolean, string>([
        [true, tt.wantDetached],
        [false, tt.wantBranch],
      ]);
      for (const [detached, want] of cases) {
        const r = { ...tt.request, detached };
        const d = guard.decide(r, scope({ worktree: wt, taskDir }), identity);
        expect({ detached, d }).toEqual({ detached, d: { deny: want !== "", reason: want } });
      }
    });
  }
});

describe("TestDecideEditWindows", () => {
  const wt = "C:\\Users\\me\\t\\api";
  const outside = "tsumugi: 担当の worktree（" + wt + "）の外のファイルは編集できません。";
  const tests: { name: string; path: string; wantDeny: boolean }[] = [
    { name: "\\ の書き方", path: "C:\\Users\\me\\t\\api\\a.go", wantDeny: false },
    { name: "大文字と小文字と / が違う", path: "c:/users/me/T/API/a.go", wantDeny: false },
    { name: "Git Bash の書き方", path: "/c/Users/me/t/api/a.go", wantDeny: false },
    { name: "相対パスは Cwd 基準", path: "sub\\x.go", wantDeny: false },
    { name: "前方一致の罠", path: "C:\\Users\\me\\t\\api-2\\x", wantDeny: true },
    { name: ".. で外へ出る", path: "C:\\Users\\me\\t\\api\\..\\web\\x", wantDeny: true },
    { name: "ほかのドライブ", path: "D:\\x", wantDeny: true },
    { name: "UNC", path: "\\\\srv\\share\\x", wantDeny: true },
    { name: "ドライブの無い / で始まる", path: "/tmp/x", wantDeny: true },
    { name: "ドライブの無い \\ で始まる", path: "\\Users\\me\\t\\api\\x", wantDeny: true },
    { name: "ドライブの相対", path: "C:x", wantDeny: true },
    { name: "ドライブの無い \\c\\ で始まる", path: "\\c\\Users\\me\\t\\api\\x", wantDeny: true },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      for (const tool of editTools) {
        const d = guard.decide(request({ tool, path: tt.path, cwd: wt }), scope({ worktree: wt }), identity);
        expect(d.deny).toBe(tt.wantDeny);
        if (tt.wantDeny) {
          expect(d.reason).toBe(outside);
        }
      }
    });
  }
});

describe("TestDecideBashWindowsSibling", () => {
  const taskDir = "C:\\Users\\me\\t";
  const wt = "C:\\Users\\me\\t\\api";
  const reason = "tsumugi: 同じタスクのほかの worktree には触れません。";
  const tests: { command: string; wantDeny: boolean }[] = [
    { command: "cat /c/Users/me/t/web/a", wantDeny: true },
    { command: "cat C:/Users/me/t/web/a", wantDeny: true },
    { command: 'cat "C:\\Users\\me\\t\\web\\a"', wantDeny: true },
    { command: 'cat "C:\\\\Users\\\\me\\\\t\\\\WEB\\\\a"', wantDeny: true },
    { command: "cat /c/Users/me/t/api/a", wantDeny: false },
    { command: "ls C:\\Users\\me\\t", wantDeny: false },
  ];
  for (const tt of tests) {
    test(tt.command, () => {
      const d = guard.decide(
        request({ tool: "Bash", command: tt.command, cwd: wt }),
        scope({ worktree: wt, taskDir }),
        identity,
      );
      expect(d.deny).toBe(tt.wantDeny);
      if (tt.wantDeny) {
        expect(d.reason).toBe(reason);
      }
    });
  }
});

describe("TestDecideBashWindowsGitExe", () => {
  const reason = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。";
  const wt = "C:\\w";
  test("DecideBashWindowsGitExe", () => {
    for (const command of [
      "git.exe switch x",
      "C:/Git/cmd/git.exe checkout main",
      "GIT.EXE worktree add y",
      "A+=1 git.exe worktree add ../zz",
    ]) {
      const d = guard.decide(request({ tool: "Bash", command, cwd: wt }), scope({ worktree: wt }), identity);
      expect({ command, d }).toEqual({ command, d: { deny: true, reason } });
    }
  });
  test("Unix の書き方では git.exe を見ない", () => {
    const d = guard.decide(
      request({ tool: "Bash", command: "git.exe switch x", cwd: "/w" }),
      scope({ worktree: "/w" }),
      identity,
    );
    expect(d.deny).toBe(false);
  });
});

describe("TestDecidePowerShell", () => {
  test("DecidePowerShell", () => {
    const reason = "tsumugi: PowerShell のツールは使えません。Bash を使ってください。";
    for (const wt of ["/w", "C:\\w"]) {
      const d = guard.decide(
        request({ tool: "PowerShell", command: "Get-ChildItem", cwd: wt }),
        scope({ worktree: wt }),
        identity,
      );
      expect({ wt, d }).toEqual({ wt, d: { deny: true, reason } });
    }
  });
});

describe("TestDecideEditUnresolvable", () => {
  test("DecideEditUnresolvable", () => {
    // resolve がたどりきれないとき("" を返すとき)は、worktree の中の字面でも拒否する
    const wt = "/w/task/repo";
    const unresolvable = (p: string) => (p === wt + "/loop/x" ? "" : p);
    let d = guard.decide(
      request({ tool: "Edit", path: wt + "/loop/x", cwd: wt }),
      scope({ worktree: wt }),
      unresolvable,
    );
    expect(d.deny).toBe(true);
    // worktree 自身がたどりきれないときも、"" どうしで一致させない
    d = guard.decide(request({ tool: "Edit", path: wt + "/x", cwd: wt }), scope({ worktree: wt }), () => "");
    expect(d.deny).toBe(true);
  });
});

describe("TestDecideEditTilde", () => {
  test("DecideEditTilde", () => {
    const reason = "tsumugi: ~ で始まるパスは使えません。絶対パスか、worktree からの相対パスで指定してください。";
    for (const wt of ["/w/task/repo", "C:\\Users\\me\\t\\api"]) {
      for (const p of ["~/x", "~\\x", "~", "~user/x"]) {
        const d = guard.decide(request({ tool: "Edit", path: p, cwd: wt }), scope({ worktree: wt }), identity);
        expect({ worktree: quote(wt), path: quote(p), d }).toEqual({
          worktree: quote(wt),
          path: quote(p),
          d: { deny: true, reason },
        });
      }
      const d = guard.decide(request({ tool: "Edit", path: "a/~b", cwd: wt }), scope({ worktree: wt }), identity);
      expect({ worktree: wt, deny: d.deny }).toEqual({ worktree: wt, deny: false });
    }
  });
});

describe("TestDecideBashWindowsSiblingNonASCII", () => {
  test("DecideBashWindowsSiblingNonASCII", () => {
    // 兄弟の検出はコマンドの写しと同じく Unicode 全体で小文字にそろえる(ASCII 以外の大文字を含む taskDir でも外さない)
    const taskDir = "C:\\Users\\Ärger\\t";
    const wt = taskDir + "\\api";
    for (const cmd of ["cat C:\\Users\\Ärger\\t\\web\\x", "cat c:\\users\\ärger\\t\\WEB\\x"]) {
      const d = guard.decide(
        request({ tool: "Bash", command: cmd, cwd: wt }),
        scope({ worktree: wt, taskDir }),
        identity,
      );
      expect({ cmd, deny: d.deny }).toEqual({ cmd, deny: true });
    }
    const d = guard.decide(
      request({ tool: "Bash", command: "cat C:\\Users\\Ärger\\t\\api\\x", cwd: wt }),
      scope({ worktree: wt, taskDir }),
      identity,
    );
    expect(d.deny).toBe(false);
  });
});

const unapproved =
  "tsumugi: まだ spec が承認されていません。実装に入る前に spec を ws_spec でリードに送り、承認を待ってください。読む・調べる・ws_branch でブランチを切ることはできます。";

describe("TestDecideUnapprovedEdit", () => {
  const wt = "/ws/a/tasks/x/aurora";
  const outside = "tsumugi: 担当の worktree（" + wt + "）の外のファイルは編集できません。";
  for (const tool of editTools) {
    test(tool + " は worktree の中なら承認待ちで拒否", () => {
      for (const detached of [false, true]) {
        const r = request({ tool, path: wt + "/a.go", cwd: wt, unapproved: true, detached });
        // ブランチがまだ無くても、先に spec を送らせる
        expect({ detached, d: guard.decide(r, scope({ worktree: wt }), identity) }).toEqual({
          detached,
          d: { deny: true, reason: unapproved },
        });
      }
    });

    test(tool + " は worktree の外なら今どおり外の理由で拒否", () => {
      const r = request({ tool, path: "/etc/hosts", cwd: wt, unapproved: true });
      expect(guard.decide(r, scope({ worktree: wt }), identity)).toEqual({ deny: true, reason: outside });
    });
  }
});

describe("TestDecideUnapprovedCommit", () => {
  const taskDir = "/ws/a/tasks/x";
  const wt = taskDir + "/aurora";
  const bash = (command: string) => request({ tool: "Bash", command, cwd: wt, unapproved: true });
  for (const command of ["git commit -m x", "git -C . commit -am x", "env A=1 git commit"]) {
    test(command + " は承認待ちで拒否", () => {
      expect(guard.decide(bash(command), scope({ worktree: wt, taskDir }), identity)).toEqual({
        deny: true,
        reason: unapproved,
      });
    });
  }
  for (const command of ["git status", "git diff", "git log", "cat x.ts"]) {
    test(command + " は承認待ちでも通す", () => {
      expect(guard.decide(bash(command), scope({ worktree: wt, taskDir }), identity)).toEqual({
        deny: false,
        reason: "",
      });
    });
  }
  test("承認待ちでブランチも無いコミットは承認待ちの理由", () => {
    const r = { ...bash("git commit -m x"), detached: true };
    expect(guard.decide(r, scope({ worktree: wt, taskDir }), identity)).toEqual({ deny: true, reason: unapproved });
  });
  test("承認待ちでも、ブランチの切り替えはブランチの理由のまま", () => {
    expect(guard.decide(bash("git switch -c x"), scope({ worktree: wt, taskDir }), identity)).toEqual({
      deny: true,
      reason: "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。",
    });
  });
  test("承認待ちでも、ほかの worktree を指すコマンドは兄弟の理由のまま", () => {
    expect(
      guard.decide(bash("cat " + taskDir + "/warden-tf/main.tf"), scope({ worktree: wt, taskDir }), identity),
    ).toEqual({ deny: true, reason: "tsumugi: 同じタスクのほかの worktree には触れません。" });
  });
});

describe("TestDecideApproved", () => {
  const wt = "/ws/a/tasks/x/aurora";
  test("承認済みなら worktree の中の編集とコミットを通す", () => {
    for (const tool of editTools) {
      expect(guard.decide(request({ tool, path: wt + "/a.go", cwd: wt }), scope({ worktree: wt }), identity)).toEqual({
        deny: false,
        reason: "",
      });
    }
    expect(
      guard.decide(request({ tool: "Bash", command: "git commit -m x", cwd: wt }), scope({ worktree: wt }), identity),
    ).toEqual({ deny: false, reason: "" });
  });
});

describe("hostGit", () => {
  const cases: [command: string, deny: boolean][] = [
    ["git push", true],
    ["git -C . push origin HEAD", true],
    ["git fetch && git merge origin/main", true],
    ["git pull --rebase", true],
    ["git commit -m push", false],
    ["git rebase origin/main", false],
    ["gh pr create --head x", false],
  ];
  for (const [command, deny] of cases) {
    test(command, () => {
      const r = request({ tool: "Bash", command, cwd: "/t/a" });
      const s = scope({ worktree: "/t/a", taskDir: "/t" });
      const lead: guard.LeadScope = { taskDir: "/t", own: [{ dir: "/t/a", detached: false }], agents: [] };
      const got = [
        guard.decide(r, { ...s, hostGit: true }, identity),
        guard.decideLead(r, { ...lead, hostGit: true }, identity),
      ];
      for (const d of got) {
        expect(d.deny).toBe(deny);
        if (deny) expect(d.reason).toContain("ws_push");
      }
      // アプリが代わりにしない PC では止めない
      expect(guard.decide(r, s, identity).deny).toBe(false);
      expect(guard.decideLead(r, lead, identity).deny).toBe(false);
    });
  }
});

describe("参照を消す git の案内", () => {
  const cases: [command: string, tool: string | undefined][] = [
    ["git branch -d old", "ws_delete_ref"],
    ["git -C a branch -D old", "ws_delete_ref"],
    ["git branch -fd old", "ws_delete_ref"],
    ["git branch old --delete", "ws_delete_ref"],
    ["git tag -d v1 && ls", "ws_delete_ref"],
    ["git tag --del v1", "ws_delete_ref"],
    ["git branch -dr origin/old", "ws_fetch"],
    ["git branch --remotes -d origin/old", "ws_fetch"],
    ["git branch old abc", undefined],
    ["git branch -uorigin/dev", undefined],
    ["git branch --set-upstream-to=origin/dev", undefined],
    ["git branch -r", undefined],
    ["git branch --sort -committerdate", undefined],
    ["git tag --sort -creatordate", undefined],
    ["git tag -a v1 -mdone", undefined],
    ["git update-ref -d refs/tags/v1", undefined],
    ["rm -d x", undefined],
  ];
  for (const [command, tool] of cases) {
    test(command, () => {
      const r = request({ tool: "Bash", command, cwd: "/t" });
      const lead: guard.LeadScope = { taskDir: "/t", own: [{ dir: "/t/a", detached: false }], agents: [] };
      const got = guard.decideLead(r, { ...lead, hostGit: true }, identity);
      expect([got.deny, got.reason.includes(tool ?? "")]).toEqual([tool !== undefined, true]);
      // エージェントは自分で消せる。アプリが代わりにしない PC では、リードも止めない
      const s = { ...scope({ worktree: "/t/a", taskDir: "/t" }), hostGit: true };
      expect(guard.decide(r, s, identity).deny).toBe(false);
      expect(guard.decideLead(r, lead, identity).deny).toBe(false);
    });
  }
});
