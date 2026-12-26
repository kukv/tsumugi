import { describe, expect, test } from "bun:test";
import * as guard from "./guard";

const identity = (p: string) => p;

// 書かなかったフィールドをゼロ値で埋める
function request(r: Partial<guard.Request>): guard.Request {
  return { tool: "", path: "", command: "", cwd: "", detached: false, unapproved: false, ...r };
}

const editTools = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const outside = "tsumugi: リードの worktree の外のファイルは編集できません。";
const readOnly = "tsumugi: シニアの worktree は読むだけにしてください。";
const switches = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。";
const noBranch = (name: string) =>
  "tsumugi: worktree（" +
  name +
  "）にまだブランチがありません。変更の内容に合う名前と worktree の名前（" +
  name +
  "）を ws_branch に渡してブランチを切り、やり直してください。";

// Mac の書き方。リードの worktree は nimbus、シニアの worktree は aurora-2
const taskDir = "/ws/a/tasks/x";
const nimbus = taskDir + "/nimbus";
const aurora2 = taskDir + "/aurora-2";
function scope(detached: boolean): guard.LeadScope {
  return { taskDir, own: [{ dir: nimbus, detached }], seniors: [aurora2] };
}

// Windows の書き方
const winTask = "C:\\Users\\me\\t";
const winNimbus = winTask + "\\nimbus";
const winAurora2 = winTask + "\\aurora-2";
function winScope(detached: boolean): guard.LeadScope {
  return { taskDir: winTask, own: [{ dir: winNimbus, detached }], seniors: [winAurora2] };
}

describe("TestLeadEdit", () => {
  const tests: { name: string; path: string; want: string }[] = [
    { name: "リードの worktree の中", path: nimbus + "/a.ts", want: "" },
    { name: "相対パスは cwd 基準", path: "nimbus/a.ts", want: "" },
    { name: "リードの worktree そのもの", path: nimbus, want: "" },
    { name: "シニアの worktree", path: aurora2 + "/x.ts", want: outside },
    { name: "相対のシニアの worktree", path: "aurora-2/x.ts", want: outside },
    { name: "タスクのディレクトリの直下", path: taskDir + "/notes.md", want: outside },
    { name: "タスクの外", path: "/etc/hosts", want: outside },
    { name: ".. でシニアへ出る", path: nimbus + "/../aurora-2/x.ts", want: outside },
    { name: "前方一致の罠", path: nimbus + "-2/x.ts", want: outside },
    { name: "パスが無い", path: "", want: "tsumugi: 編集するファイルのパスが分かりません。" },
    {
      name: "~ で始まる",
      path: "~/x",
      want: "tsumugi: ~ で始まるパスは使えません。絶対パスか、worktree からの相対パスで指定してください。",
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      for (const tool of editTools) {
        const d = guard.decideLead(request({ tool, path: tt.path, cwd: taskDir }), scope(false), identity);
        expect({ tool, d }).toEqual({ tool, d: { deny: tt.want !== "", reason: tt.want } });
      }
    });
  }

  test("ブランチの無い worktree は ws_branch に名前を渡すよう伝えて拒否", () => {
    for (const tool of editTools) {
      const d = guard.decideLead(request({ tool, path: nimbus + "/a.ts", cwd: taskDir }), scope(true), identity);
      expect({ tool, d }).toEqual({ tool, d: { deny: true, reason: noBranch("nimbus") } });
    }
  });

  test("worktree ごとの detached を見る", () => {
    const s: guard.LeadScope = {
      taskDir,
      own: [
        { dir: nimbus, detached: true },
        { dir: taskDir + "/warden", detached: false },
      ],
      seniors: [aurora2],
    };
    // Request.detached は見ない
    let d = guard.decideLead(
      request({ tool: "Edit", path: taskDir + "/warden/a.ts", cwd: taskDir, detached: true }),
      s,
      identity,
    );
    expect(d).toEqual({ deny: false, reason: "" });
    d = guard.decideLead(request({ tool: "Edit", path: nimbus + "/a.ts", cwd: taskDir }), s, identity);
    expect(d).toEqual({ deny: true, reason: noBranch("nimbus") });
  });

  test("シンボリックリンクで外へ出るパスは拒否", () => {
    const link = (p: string) => (p === nimbus + "/link/x.ts" ? aurora2 + "/x.ts" : p);
    const d = guard.decideLead(
      request({ tool: "Edit", path: nimbus + "/link/x.ts", cwd: taskDir }),
      scope(false),
      link,
    );
    expect(d).toEqual({ deny: true, reason: outside });
  });

  test("たどりきれないパスは拒否", () => {
    let d = guard.decideLead(request({ tool: "Edit", path: nimbus + "/a.ts", cwd: taskDir }), scope(false), () => "");
    expect(d).toEqual({ deny: true, reason: outside });
    // リードの worktree が無ければ、どこも編集できない
    d = guard.decideLead(
      request({ tool: "Edit", path: nimbus + "/a.ts", cwd: taskDir }),
      { taskDir, own: [], seniors: [aurora2] },
      identity,
    );
    expect(d).toEqual({ deny: true, reason: outside });
  });

  test("ほかの道具は止めない", () => {
    const d = guard.decideLead(
      request({ tool: "Read", path: aurora2 + "/x.ts", cwd: taskDir }),
      scope(false),
      identity,
    );
    expect(d.deny).toBe(false);
  });
});

describe("TestLeadEditWindows", () => {
  const tests: { name: string; path: string; want: string }[] = [
    { name: "\\ の書き方", path: winNimbus + "\\a.ts", want: "" },
    { name: "大文字と小文字と / が違う", path: "c:/users/me/T/NIMBUS/a.ts", want: "" },
    { name: "Git Bash の書き方", path: "/c/Users/me/t/nimbus/a.ts", want: "" },
    { name: "相対パスは cwd 基準", path: "nimbus\\a.ts", want: "" },
    { name: "シニアの worktree", path: winAurora2 + "\\x.ts", want: outside },
    { name: "タスクのディレクトリの直下", path: winTask + "\\notes.md", want: outside },
    { name: ".. でシニアへ出る", path: winNimbus + "\\..\\aurora-2\\x", want: outside },
    { name: "ドライブの無い / で始まる", path: "/tmp/x", want: outside },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      for (const tool of editTools) {
        const d = guard.decideLead(request({ tool, path: tt.path, cwd: winTask }), winScope(false), identity);
        expect({ tool, d }).toEqual({ tool, d: { deny: tt.want !== "", reason: tt.want } });
      }
    });
  }

  test("ブランチの無い worktree", () => {
    const d = guard.decideLead(
      request({ tool: "Edit", path: winNimbus + "\\a.ts", cwd: winTask }),
      winScope(true),
      identity,
    );
    expect(d).toEqual({ deny: true, reason: noBranch("nimbus") });
  });
});

describe("TestLeadBashCommon", () => {
  const tests = [
    "git worktree add ../x",
    "git switch main",
    "git -C nimbus checkout main",
    "git -C aurora-2 switch -c y",
    "cd nimbus && git checkout -b y",
    "A+=1 git -C nimbus switch -c x",
    "A+=1 git worktree add ../zz",
  ];
  for (const command of tests) {
    test(command, () => {
      for (const detached of [true, false]) {
        const d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(detached), identity);
        expect({ detached, d }).toEqual({ detached, d: { deny: true, reason: switches } });
      }
    });
  }

  test("PowerShell は拒否", () => {
    const reason = "tsumugi: PowerShell の道具は使えません。Bash を使ってください。";
    for (const s of [scope(false), winScope(false)]) {
      const d = guard.decideLead(
        request({ tool: "PowerShell", command: "Get-ChildItem", cwd: s.taskDir }),
        s,
        identity,
      );
      expect({ taskDir: s.taskDir, d }).toEqual({ taskDir: s.taskDir, d: { deny: true, reason } });
    }
  });
});

describe("TestLeadBashCommitDetached", () => {
  const tests = [
    "git -C nimbus commit -m x",
    "git -C " + nimbus + " commit -m x",
    "cd nimbus && git commit -m x",
    "git -C nimbus add . && git -C nimbus merge y",
    "A+=1 git -C nimbus commit -m x",
  ];
  for (const command of tests) {
    test(command, () => {
      let d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(true), identity);
      expect(d).toEqual({ deny: true, reason: noBranch("nimbus") });
      d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(false), identity);
      expect(d).toEqual({ deny: false, reason: "" });
    });
  }

  test("cwd がリードの worktree の中", () => {
    const d = guard.decideLead(
      request({ tool: "Bash", command: "git commit -m x", cwd: nimbus }),
      scope(true),
      identity,
    );
    expect(d).toEqual({ deny: true, reason: noBranch("nimbus") });
  });

  test("merge --abort は止めない", () => {
    const d = guard.decideLead(
      request({ tool: "Bash", command: "git -C nimbus merge --abort", cwd: taskDir }),
      scope(true),
      identity,
    );
    expect(d.deny).toBe(false);
  });
});

describe("TestLeadBashSeniorRead", () => {
  const tests = [
    "cat aurora-2/x.ts",
    "ls aurora-2",
    "git -C aurora-2 diff",
    "git -C aurora-2 log --oneline",
    "grep -r foo " + taskDir + "/aurora-2",
    "cat aurora-2/x.ts | grep foo",
    "head -n 5 ./aurora-2/x.ts",
    "find aurora-2 -name '*.ts'",
    "cd aurora-2 && git status",
    "git -C aurora-2 log --grep=export",
    "git -C aurora-2 log",
    "git -C aurora-2 log --format=x",
    "find . -name '*.ts'",
    "git -C aurora-2 grep -c foo",
    "rg foo aurora-2",
    "ls",
    "ls .",
    "ls " + aurora2 + "/",
    "cat 'aurora-2/a b.ts'",
    "cat aurora-2/x 2>/dev/null",
    "cat aurora-2/x 2> /dev/null",
    "ls aurora-2 >/dev/null",
    "cat aurora-2/x &>/dev/null",
    "git -C aurora-2 log 2>&1",
    "git -C aurora-2 log >&2",
  ];
  for (const command of tests) {
    test(command, () => {
      const d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(false), identity);
      expect(d).toEqual({ deny: false, reason: "" });
    });
  }
});

describe("TestLeadBashSeniorWrite", () => {
  const tests = [
    "sed -i s/a/b/ aurora-2/x.ts",
    "echo x > aurora-2/y",
    "echo x >> aurora-2/y",
    "echo x >aurora-2/y",
    "git -C aurora-2 commit -m x",
    "git -C aurora-2 push",
    "rm aurora-2/x",
    "cp a " + taskDir + "/aurora-2/b",
    "cd aurora-2 && git commit -m x",
    "cd " + aurora2 + " && rm x",
    "cat aurora-2/x > aurora-2/y",
    "echo x | tee aurora-2/y",
    "mv nimbus/a aurora-2/a",
    "find aurora-2 -delete",
    "find aurora-2 -name x -exec rm {} ;",
    "git -C aurora-2 diff --output=x",
    "git -c core.fsmonitor=x -C aurora-2 status",
    "rg --pre sh foo aurora-2",
    "rm nimbus/../aurora-2/x",
    "touch " + aurora2,
    "rm -rf *",
    "rm -rf .",
    "rm -rf " + taskDir,
    'rm "' + aurora2 + '/x"',
    "FOO=1 sed -i s/a/b/ aurora-2/x",
    "cp a --target-directory=aurora-2",
    "cat aurora-2/x 2>aurora-2/err",
    "cat aurora-2/x > /tmp/y",
    "cat aurora-2/x >/dev/nullx",
    "git -C nimbus --work-tree ../aurora-2 checkout -- .",
    "git -C nimbus --work-tree=../aurora-2 checkout -- .",
    "git -C nimbus --git-dir ../aurora-2/.git commit -m x",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=nimbus/x.sh git -C aurora-2 status",
    "GIT_EXTERNAL_DIFF=nimbus/x.sh git -C aurora-2 diff",
    "GIT_WORK_TREE=../aurora-2 git -C nimbus checkout -- .",
    "env PAGER=x cat aurora-2/x",
    "git -C aurora-2 log2>/dev/null",
    "git -C aurora-2 status0>&1",
    "export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "export GIT_WORK_TREE=../aurora-2; git -C nimbus checkout -- .",
    "declare -x GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "set -a; GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "GIT_EXTERNAL_DIFF=nimbus/x.sh; export GIT_EXTERNAL_DIFF; git -C aurora-2 diff",
    "command export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "command -p export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "time export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "builtin export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "! export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "true || ! export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "for v in 1; do export GIT_EXTERNAL_DIFF=nimbus/x.sh; done; git -C aurora-2 diff",
    "while export GIT_EXTERNAL_DIFF=nimbus/x.sh; do break; done; git -C aurora-2 diff",
    "eval export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "\\export GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "'export' GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "source nimbus/env.sh; git -C aurora-2 diff",
    ". nimbus/env.sh; git -C aurora-2 diff",
    "readonly GIT_EXTERNAL_DIFF=nimbus/x.sh; git -C aurora-2 diff",
    "for v in 1; do HOME=/ws/a/tasks/x/nimbus; done; git -C aurora-2 log",
    "if true; then HOME=/ws/a/tasks/x/nimbus; fi; git -C aurora-2 log",
    "while HOME=nimbus; do break; done; git -C aurora-2 log",
    "! HOME=nimbus; git -C aurora-2 log",
    "time HOME=nimbus; git -C aurora-2 log",
    "HOME+=/../../ws/a/tasks/x/nimbus; git -C aurora-2 log",
    "export HOME+=nimbus; git -C aurora-2 log",
  ];
  for (const command of tests) {
    test(command, () => {
      const d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(false), identity);
      expect(d).toEqual({ deny: true, reason: readOnly });
    });
  }

  test("空白のあるタスクのディレクトリ", () => {
    const spaced = "/ws/My Project/tasks/x";
    const s: guard.LeadScope = {
      taskDir: spaced,
      own: [{ dir: spaced + "/nimbus", detached: false }],
      seniors: [spaced + "/aurora-2"],
    };
    let d = guard.decideLead(
      request({ tool: "Bash", command: 'rm "' + spaced + '/aurora-2/x"', cwd: spaced }),
      s,
      identity,
    );
    expect(d).toEqual({ deny: true, reason: readOnly });
    d = guard.decideLead(
      request({ tool: "Bash", command: 'cat "' + spaced + '/aurora-2/x"', cwd: spaced }),
      s,
      identity,
    );
    expect(d).toEqual({ deny: false, reason: "" });
  });
});

describe("TestLeadBashOwn", () => {
  const tests = [
    "npm test --prefix nimbus",
    "git -C nimbus status",
    "git -C nimbus commit -m x",
    "sed -i s/a/b/ nimbus/x.ts",
    "echo x > nimbus/y",
    "rm nimbus/x",
    "cd nimbus && npm test",
    "rm aurora/x",
    "rm aurora-20/x",
    "go test ./...",
    "FOO=1 npm test --prefix nimbus",
    "export FOO=1; npm test --prefix nimbus",
    "git -C nimbus log 2>&1",
    "git -C nimbus --work-tree . status",
  ];
  for (const command of tests) {
    test(command, () => {
      const d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(false), identity);
      expect(d).toEqual({ deny: false, reason: "" });
    });
  }

  test("cwd がリードの worktree の中なら、そこからの相対で見る", () => {
    let d = guard.decideLead(request({ tool: "Bash", command: "rm -rf *", cwd: nimbus }), scope(false), identity);
    expect(d).toEqual({ deny: false, reason: "" });
    d = guard.decideLead(request({ tool: "Bash", command: "rm ../aurora-2/x", cwd: nimbus }), scope(false), identity);
    expect(d).toEqual({ deny: true, reason: readOnly });
    // . でファイルを読み込むと環境変数を置ける。後ろの読むだけの git もシニアを指すので拒否する
    for (const command of [". ./env.sh; git -C ../aurora-2 diff", "true; . -- env.sh; git -C ../aurora-2 diff"]) {
      d = guard.decideLead(request({ tool: "Bash", command, cwd: nimbus }), scope(false), identity);
      expect({ command, d }).toEqual({ command, d: { deny: true, reason: readOnly } });
    }
    d = guard.decideLead(
      request({ tool: "Bash", command: "ls .; git -C ../aurora-2 diff", cwd: nimbus }),
      scope(false),
      identity,
    );
    expect(d).toEqual({ deny: false, reason: "" });
  });
});

describe("TestLeadBashWindows", () => {
  const tests: { command: string; want: string }[] = [
    { command: "cat C:\\Users\\me\\t\\aurora-2\\x", want: "" },
    { command: "git -C aurora-2 log", want: "" },
    { command: "rm /c/Users/me/t/aurora-2/x", want: readOnly },
    { command: "rm C:/Users/me/t/AURORA-2/x", want: readOnly },
    { command: 'sed -i s/a/b/ "C:\\\\Users\\\\me\\\\t\\\\aurora-2\\\\x"', want: readOnly },
    { command: "git -C aurora-2 commit -m x", want: readOnly },
    { command: "git.exe -C aurora-2 push", want: readOnly },
    { command: "rm aurora-2\\x", want: readOnly },
    { command: "git -C nimbus status", want: "" },
    { command: "git -C nimbus --work-tree=..\\aurora-2 checkout -- .", want: readOnly },
    { command: "git -C nimbus --work-tree ..\\aurora-2 checkout -- .", want: readOnly },
    { command: "rm C:\\Users\\me\\t\\nimbus\\x", want: "" },
    { command: "git -C nimbus commit -m x", want: "" },
    { command: "A+=1 git -C nimbus switch -c x", want: switches },
    { command: "A+=1 git worktree add ../zz", want: switches },
  ];
  for (const tt of tests) {
    test(tt.command, () => {
      const d = guard.decideLead(
        request({ tool: "Bash", command: tt.command, cwd: winTask }),
        winScope(false),
        identity,
      );
      expect(d).toEqual({ deny: tt.want !== "", reason: tt.want });
    });
  }

  test("ブランチの無い worktree での commit", () => {
    for (const command of [
      "git -C C:\\Users\\me\\t\\NIMBUS commit -m x",
      "A+=1 git -C C:\\Users\\me\\t\\NIMBUS commit -m x",
    ]) {
      const d = guard.decideLead(request({ tool: "Bash", command, cwd: winTask }), winScope(true), identity);
      expect({ command, d }).toEqual({ command, d: { deny: true, reason: noBranch("nimbus") } });
    }
  });
});

// 引用符の連結、大文字と小文字、less のログの書き出しで、シニアの worktree に書くのを見逃さない。
describe("TestLeadBashSeniorWriteSpelling", () => {
  const tests = [
    'rm "auro"ra-2/x',
    "rm 'aur'\"ora-2\"/x",
    "rm au\\rora-2/x",
    'cd "auro"ra-2 && rm x',
    'git -C "auro"ra-2 commit -m x',
    "rm Aurora-2/x",
    "rm AURORA-2/x",
    "rm " + taskDir + "/Aurora-2/x",
    "cd Aurora-2 && rm x",
    "less -o aurora-2/log aurora-2/x",
    "less -oaurora-2/log aurora-2/x",
    "less -O aurora-2/log aurora-2/x",
    "less -No aurora-2/log aurora-2/x",
    "less --log-file=aurora-2/log aurora-2/x",
    "less --log-file aurora-2/log aurora-2/x",
    "less --LOG-FILE=aurora-2/log aurora-2/x",
    "less --log=aurora-2/log aurora-2/x",
    "less +saurora-2/log aurora-2/x",
    "file -C -m aurora-2/magic",
    "file --compile -m aurora-2/magic",
  ];
  for (const command of tests) {
    test(command, () => {
      const d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(false), identity);
      expect(d).toEqual({ deny: true, reason: readOnly });
    });
  }

  for (const command of [
    'cat "auro"ra-2/x',
    "less aurora-2/x",
    "less -N aurora-2/x",
    "cat Aurora-2/x",
    "rm aurora/x",
  ]) {
    test("通す: " + command, () => {
      const d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(false), identity);
      expect(d).toEqual({ deny: false, reason: "" });
    });
  }
});

describe("TestLeadEditIgnoresCase", () => {
  test("Mac でも大文字と小文字を区別せずに、リードの worktree の中かを見る", () => {
    for (const tool of editTools) {
      const d = guard.decideLead(
        request({ tool, path: taskDir + "/NIMBUS/a.ts", cwd: taskDir }),
        scope(false),
        identity,
      );
      expect({ tool, d }).toEqual({ tool, d: { deny: false, reason: "" } });
      const s = guard.decideLead(
        request({ tool, path: taskDir + "/Aurora-2/a.ts", cwd: taskDir }),
        scope(false),
        identity,
      );
      expect({ tool, s }).toEqual({ tool, s: { deny: true, reason: outside } });
    }
  });
});

// Mac も大文字と小文字を区別しないので、大文字で書いた git も git とみなす。
describe("TestLeadBashUpperCaseGit", () => {
  for (const command of ["GIT switch main", "Git checkout main", "Git worktree add x", "/usr/bin/GIT switch -c x"]) {
    test(command, () => {
      const d = guard.decideLead(request({ tool: "Bash", command, cwd: taskDir }), scope(false), identity);
      expect(d).toEqual({ deny: true, reason: switches });
    });
  }
  test("ブランチの無いリードの worktree での GIT commit", () => {
    const d = guard.decideLead(
      request({ tool: "Bash", command: "GIT -C nimbus commit -m x", cwd: taskDir }),
      scope(true),
      identity,
    );
    expect(d).toEqual({ deny: true, reason: noBranch("nimbus") });
  });
});
