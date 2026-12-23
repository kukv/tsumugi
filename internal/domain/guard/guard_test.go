package guard_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/guard"
)

func identity(p string) string { return p }

func TestDecideEditPaths(t *testing.T) {
	const wt = "/w/task/repo"
	tests := []struct {
		name     string
		path     string
		cwd      string
		wantDeny bool
	}{
		{"worktree 内", wt + "/a/b.go", wt, false},
		{"相対パスは Cwd 基準", "x.go", wt, false},
		{"../ で外へ出る", "../other/x.go", wt, true},
		{"前方一致の罠", wt + "-2/x.go", wt, true},
		{"worktree 自身", wt, wt, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, tool := range []string{"Edit", "Write", "MultiEdit", "NotebookEdit"} {
				d := guard.Decide(guard.Request{Tool: tool, Path: tt.path, Cwd: tt.cwd}, guard.Scope{Worktree: wt}, identity)
				if d.Deny != tt.wantDeny {
					t.Fatalf("%s: Deny = %v, want %v", tool, d.Deny, tt.wantDeny)
				}
				if tt.wantDeny && d.Reason != "tsumugi: 担当の worktree（"+wt+"）の外のファイルは編集できません。" {
					t.Fatalf("Reason = %q", d.Reason)
				}
			}
		})
	}
}

func TestDecideBash(t *testing.T) {
	tests := []struct {
		command  string
		wantDeny bool
	}{
		{"git worktree add ../x", true},
		{"git switch main", true},
		{"git -C . checkout main", true},
		{"cd x && git checkout -b y", true},
		{"git status", false},
		{"git checkout -- a.go", false},
		{"git commit -m 'switch to x'", false},
		{"echo git switch", false},
		{"git push", false},
		{"git checkout main --", true},
		{"(git switch x)", true},
		{"true & git checkout y", true},
		{"echo $(git switch z)", true},
		{"echo `git switch z`", true},
		{"{ git switch z; }", true},
		{"FOO=1 git switch a", true},
		{"/usr/bin/git switch a", true},
		{"env git switch a", true},
		{"sudo git switch a", true},
		{"nohup git switch a", true},
		{"git --work-tree . switch a", true},
		{"git --git-dir .git checkout main", true},
		{"git --git-dir=.git switch a", true},
		{"git checkout main -- a.go", false},
		{"git -C sub status", false},
		{"FOO=1 git status", false},
		{"cd x && git log --oneline", false},
	}
	for _, tt := range tests {
		t.Run(tt.command, func(t *testing.T) {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: tt.command, Cwd: "/w"}, guard.Scope{Worktree: "/w"}, identity)
			if d.Deny != tt.wantDeny {
				t.Fatalf("Deny = %v, want %v", d.Deny, tt.wantDeny)
			}
			if tt.wantDeny && d.Reason != "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。" {
				t.Fatalf("Reason = %q", d.Reason)
			}
		})
	}
}

func TestDecideEditEmptyPath(t *testing.T) {
	for _, tool := range []string{"Edit", "Write", "MultiEdit", "NotebookEdit"} {
		d := guard.Decide(guard.Request{Tool: tool, Path: "", Cwd: "/w"}, guard.Scope{Worktree: "/w"}, identity)
		if !d.Deny || d.Reason != "tsumugi: 編集するファイルのパスが分かりません。" {
			t.Fatalf("%s: パスが空なら拒否するはず: %+v", tool, d)
		}
	}
}

func TestDecideOtherTools(t *testing.T) {
	for _, tool := range []string{"Read", "Grep"} {
		d := guard.Decide(guard.Request{Tool: tool, Path: "/etc/passwd", Cwd: "/w"}, guard.Scope{Worktree: "/w"}, identity)
		if d.Deny {
			t.Fatalf("%s: Deny = true", tool)
		}
	}
}

func TestDecideSiblingWorktree(t *testing.T) {
	const taskDir = "/ws/a/tasks/x"
	const wt = taskDir + "/br-cluster"
	const reason = "tsumugi: 同じタスクのほかの worktree には触れません。"
	tests := []struct {
		name     string
		command  string
		wantDeny bool
	}{
		{"ほかの worktree", "cat " + taskDir + "/zitadel-tf/main.tf", true},
		{"自分の worktree", "cat " + wt + "/a.go", false},
		{"前方一致で取り違えない", "ls " + taskDir + "/br-cluster-2", true},
		{"自分の worktree そのもの", "ls " + wt + " && git status", false},
		{"自分とほかの両方", "cat " + wt + "/a.go " + taskDir + "/zitadel-tf/main.tf", true},
		{"引用符の中", `cat "` + taskDir + `/zitadel-tf/main.tf"`, true},
		{"オプションの値", "git diff --no-index a.go --output=" + taskDir + "/zitadel-tf/x", true},
		{"自分の worktree から .. で出る", "cat " + wt + "/../zitadel-tf/main.tf", true},
		{"タスクのディレクトリそのもの", "ls " + taskDir + "/", false},
		{"タスクの外", "cat /ws/a/tasks/x-2/zitadel-tf/main.tf", false},
		{"自分の worktree の後ろに :", "docker run -v " + wt + ":/app img", false},
		{"自分の worktree の後ろに ,", "docker run --mount type=bind,source=" + wt + ",target=/app img", false},
		{"自分の worktree の後ろに =", "tool --map " + wt + "=/app", false},
		{"ほかの worktree の後ろに :", "docker run -v " + taskDir + "/zitadel-tf:/app img", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: tt.command, Cwd: wt}, guard.Scope{Worktree: wt, TaskDir: taskDir}, identity)
			if d.Deny != tt.wantDeny {
				t.Fatalf("Deny = %v, want %v", d.Deny, tt.wantDeny)
			}
			if tt.wantDeny && d.Reason != reason {
				t.Fatalf("Reason = %q", d.Reason)
			}
		})
	}

	t.Run("taskDir に空白があっても見る", func(t *testing.T) {
		const spaced = "/ws/My Project/tasks/x"
		own := spaced + "/br-cluster"
		for cmd, wantDeny := range map[string]bool{
			`cat "` + spaced + `/zitadel-tf/main.tf"`: true,
			`cat "` + spaced + `/br-cluster/a.go"`:    false,
		} {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: cmd, Cwd: own}, guard.Scope{Worktree: own, TaskDir: spaced}, identity)
			if d.Deny != wantDeny || (wantDeny && d.Reason != reason) {
				t.Errorf("%s: got %+v, want Deny = %v", cmd, d, wantDeny)
			}
		}
	})
	t.Run("taskDir がゼロ値なら判定しない", func(t *testing.T) {
		d := guard.Decide(guard.Request{Tool: "Bash", Command: "cat " + taskDir + "/zitadel-tf/main.tf", Cwd: wt}, guard.Scope{Worktree: wt}, identity)
		if d.Deny {
			t.Fatalf("Deny = true: %+v", d)
		}
	})
	t.Run("ブランチの切り替えは前と同じ理由で拒否", func(t *testing.T) {
		d := guard.Decide(guard.Request{Tool: "Bash", Command: "git switch main", Cwd: wt}, guard.Scope{Worktree: wt, TaskDir: taskDir}, identity)
		if !d.Deny || d.Reason != "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。" {
			t.Fatalf("got %+v", d)
		}
	})
}

func TestDecideDetached(t *testing.T) {
	const taskDir = "/ws/a/tasks/x"
	const wt = taskDir + "/br-cluster"
	const (
		noBranch = "tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。"
		outside  = "tsumugi: 担当の worktree（" + wt + "）の外のファイルは編集できません。"
		noPath   = "tsumugi: 編集するファイルのパスが分かりません。"
		switches = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"
		sibling  = "tsumugi: 同じタスクのほかの worktree には触れません。"
	)
	edit := func(tool, path string) guard.Request { return guard.Request{Tool: tool, Path: path, Cwd: wt} }
	bash := func(command string) guard.Request { return guard.Request{Tool: "Bash", Command: command, Cwd: wt} }
	// 理由が空なら止めない
	tests := []struct {
		name         string
		request      guard.Request
		wantDetached string
		wantBranch   string
	}{
		{"中への Edit", edit("Edit", wt+"/a.go"), noBranch, ""},
		{"中への Write", edit("Write", wt+"/a.go"), noBranch, ""},
		{"中への MultiEdit", edit("MultiEdit", wt+"/a.go"), noBranch, ""},
		{"中への NotebookEdit", edit("NotebookEdit", wt+"/a.ipynb"), noBranch, ""},
		{"外への Edit", edit("Edit", "/etc/hosts"), outside, outside},
		{"パスの無い Edit", edit("Edit", ""), noPath, noPath},
		{"中の Read", edit("Read", wt+"/a.go"), "", ""},

		{"commit", bash("git commit -m x"), noBranch, ""},
		{"add のあとの commit", bash("git add . && git commit -m x"), noBranch, ""},
		{"merge", bash("git -C . merge y"), noBranch, ""},
		{"cherry-pick", bash("git cherry-pick a"), noBranch, ""},
		{"revert", bash("git revert a"), noBranch, ""},
		{"am", bash("git am p"), noBranch, ""},
		{"merge --abort", bash("git merge --abort"), "", ""},
		{"merge --quit", bash("git merge --quit"), "", ""},
		{"cherry-pick --abort", bash("git cherry-pick --abort"), "", ""},
		{"cherry-pick --quit", bash("git -C . cherry-pick --quit 2>&1"), "", ""},
		{"revert --abort", bash("git revert --abort"), "", ""},
		{"revert --quit", bash("git revert --quit"), "", ""},
		{"am --abort", bash("git am --abort"), "", ""},
		{"am --quit", bash("git am --quit"), "", ""},
		{"merge --continue", bash("git merge --continue"), noBranch, ""},
		{"cherry-pick --continue", bash("git cherry-pick --continue"), noBranch, ""},
		{"revert --continue", bash("git revert --continue"), noBranch, ""},
		{"am --continue", bash("git am --continue"), noBranch, ""},
		{"--abort が値の merge", bash("git merge -m --abort y"), noBranch, ""},
		{"--abort に似た引数の merge", bash("git merge --abort-x"), noBranch, ""},
		{"commit --abort", bash("git commit --abort"), noBranch, ""},
		{"merge --abort のあとの commit", bash("git merge --abort && git commit -m x"), noBranch, ""},

		{"switch -c", bash("git switch -c x"), noBranch, switches},
		{"checkout -b", bash("git checkout -b x"), noBranch, switches},
		{"worktree", bash("git worktree add ../x"), switches, switches},
		{"ほかの worktree での commit", bash("git -C " + taskDir + "/zitadel-tf commit -m x"), sibling, sibling},

		{"status", bash("git status"), "", ""},
		{"log --grep commit", bash("git log --grep commit"), "", ""},
		{"diff", bash("git diff"), "", ""},
		{"fetch", bash("git fetch"), "", ""},
		{"ファイルを戻す checkout", bash("git checkout -- a.go"), "", ""},
		{"git でないコマンド", bash("go test ./..."), "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for detached, want := range map[bool]string{true: tt.wantDetached, false: tt.wantBranch} {
				r := tt.request
				r.Detached = detached
				d := guard.Decide(r, guard.Scope{Worktree: wt, TaskDir: taskDir}, identity)
				if d.Deny != (want != "") || d.Reason != want {
					t.Errorf("Detached = %v: got %+v, want Reason = %q", detached, d, want)
				}
			}
		})
	}
}

func TestDecideEditWindows(t *testing.T) {
	const wt = `C:\Users\me\t\api`
	const outside = "tsumugi: 担当の worktree（" + wt + "）の外のファイルは編集できません。"
	tests := []struct {
		name     string
		path     string
		wantDeny bool
	}{
		{"\\ の書き方", `C:\Users\me\t\api\a.go`, false},
		{"大文字と小文字と / が違う", `c:/users/me/T/API/a.go`, false},
		{"Git Bash の書き方", `/c/Users/me/t/api/a.go`, false},
		{"相対パスは Cwd 基準", `sub\x.go`, false},
		{"前方一致の罠", `C:\Users\me\t\api-2\x`, true},
		{".. で外へ出る", `C:\Users\me\t\api\..\web\x`, true},
		{"ほかのドライブ", `D:\x`, true},
		{"UNC", `\\srv\share\x`, true},
		{"ドライブの無い / で始まる", `/tmp/x`, true},
		{"ドライブの無い \\ で始まる", `\Users\me\t\api\x`, true},
		{"ドライブの相対", `C:x`, true},
		{"ドライブの無い \\c\\ で始まる", `\c\Users\me\t\api\x`, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, tool := range []string{"Edit", "Write", "MultiEdit", "NotebookEdit"} {
				d := guard.Decide(guard.Request{Tool: tool, Path: tt.path, Cwd: wt}, guard.Scope{Worktree: wt}, identity)
				if d.Deny != tt.wantDeny {
					t.Fatalf("%s: Deny = %v, want %v", tool, d.Deny, tt.wantDeny)
				}
				if tt.wantDeny && d.Reason != outside {
					t.Fatalf("Reason = %q", d.Reason)
				}
			}
		})
	}
}

func TestDecideBashWindowsSibling(t *testing.T) {
	const taskDir = `C:\Users\me\t`
	const wt = `C:\Users\me\t\api`
	const reason = "tsumugi: 同じタスクのほかの worktree には触れません。"
	tests := []struct {
		command  string
		wantDeny bool
	}{
		{`cat /c/Users/me/t/web/a`, true},
		{`cat C:/Users/me/t/web/a`, true},
		{`cat "C:\Users\me\t\web\a"`, true},
		{`cat "C:\\Users\\me\\t\\WEB\\a"`, true},
		{`cat /c/Users/me/t/api/a`, false},
		{`ls C:\Users\me\t`, false},
	}
	for _, tt := range tests {
		t.Run(tt.command, func(t *testing.T) {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: tt.command, Cwd: wt}, guard.Scope{Worktree: wt, TaskDir: taskDir}, identity)
			if d.Deny != tt.wantDeny {
				t.Fatalf("Deny = %v, want %v", d.Deny, tt.wantDeny)
			}
			if tt.wantDeny && d.Reason != reason {
				t.Fatalf("Reason = %q", d.Reason)
			}
		})
	}
}

func TestDecideBashWindowsGitExe(t *testing.T) {
	const reason = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"
	const wt = `C:\w`
	for _, command := range []string{"git.exe switch x", "C:/Git/cmd/git.exe checkout main", "GIT.EXE worktree add y"} {
		d := guard.Decide(guard.Request{Tool: "Bash", Command: command, Cwd: wt}, guard.Scope{Worktree: wt}, identity)
		if !d.Deny || d.Reason != reason {
			t.Errorf("%s: got %+v", command, d)
		}
	}
	t.Run("Unix の書き方では git.exe を見ない", func(t *testing.T) {
		d := guard.Decide(guard.Request{Tool: "Bash", Command: "git.exe switch x", Cwd: "/w"}, guard.Scope{Worktree: "/w"}, identity)
		if d.Deny {
			t.Fatalf("got %+v", d)
		}
	})
}

func TestDecidePowerShell(t *testing.T) {
	const reason = "tsumugi: PowerShell の道具は使えません。Bash を使ってください。"
	for _, wt := range []string{"/w", `C:\w`} {
		d := guard.Decide(guard.Request{Tool: "PowerShell", Command: "Get-ChildItem", Cwd: wt}, guard.Scope{Worktree: wt}, identity)
		if !d.Deny || d.Reason != reason {
			t.Errorf("%s: got %+v", wt, d)
		}
	}
}

func TestDecideEditUnresolvable(t *testing.T) {
	// resolve がたどりきれないとき("" を返すとき)は、worktree の中の字面でも拒否する
	const wt = "/w/task/repo"
	unresolvable := func(p string) string {
		if p == wt+"/loop/x" {
			return ""
		}
		return p
	}
	d := guard.Decide(guard.Request{Tool: "Edit", Path: wt + "/loop/x", Cwd: wt}, guard.Scope{Worktree: wt}, unresolvable)
	if !d.Deny {
		t.Fatal("たどりきれないパスを通した")
	}
	// worktree 自身がたどりきれないときも、"" どうしで一致させない
	d = guard.Decide(guard.Request{Tool: "Edit", Path: wt + "/x", Cwd: wt}, guard.Scope{Worktree: wt}, func(string) string { return "" })
	if !d.Deny {
		t.Fatal("worktree がたどりきれないのに通した")
	}
}

func TestDecideEditTilde(t *testing.T) {
	const reason = "tsumugi: ~ で始まるパスは使えません。絶対パスか、worktree からの相対パスで指定してください。"
	for _, wt := range []string{"/w/task/repo", `C:\Users\me\t\api`} {
		for _, p := range []string{"~/x", `~\x`, "~", "~user/x"} {
			d := guard.Decide(guard.Request{Tool: "Edit", Path: p, Cwd: wt}, guard.Scope{Worktree: wt}, identity)
			if !d.Deny || d.Reason != reason {
				t.Errorf("worktree %q, path %q: %+v, want 拒否", wt, p, d)
			}
		}
		if d := guard.Decide(guard.Request{Tool: "Edit", Path: "a/~b", Cwd: wt}, guard.Scope{Worktree: wt}, identity); d.Deny {
			t.Errorf("worktree %q: a/~b を拒否した: %+v", wt, d)
		}
	}
}

func TestDecideBashWindowsSiblingNonASCII(t *testing.T) {
	// 兄弟の検出はコマンドの写しと同じく Unicode 全体で小文字にそろえる(ASCII 以外の大文字を含む TaskDir でも外さない)
	const taskDir = `C:\Users\Ärger\t`
	const wt = taskDir + `\api`
	for _, cmd := range []string{`cat C:\Users\Ärger\t\web\x`, `cat c:\users\ärger\t\WEB\x`} {
		d := guard.Decide(guard.Request{Tool: "Bash", Command: cmd, Cwd: wt}, guard.Scope{Worktree: wt, TaskDir: taskDir}, identity)
		if !d.Deny {
			t.Errorf("%q を通した", cmd)
		}
	}
	if d := guard.Decide(guard.Request{Tool: "Bash", Command: `cat C:\Users\Ärger\t\api\x`, Cwd: wt}, guard.Scope{Worktree: wt, TaskDir: taskDir}, identity); d.Deny {
		t.Errorf("自分の worktree を拒否した: %+v", d)
	}
}
