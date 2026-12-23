package git

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// isolate はユーザーの git の設定に左右されないようにする。
func isolate(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git がない")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_SYSTEM", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_AUTHOR_NAME", "t")
	t.Setenv("GIT_AUTHOR_EMAIL", "t@example.com")
	t.Setenv("GIT_COMMITTER_NAME", "t")
	t.Setenv("GIT_COMMITTER_EMAIL", "t@example.com")
}

func gitT(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func commitFile(t *testing.T, dir, name string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0o644); err != nil {
		t.Fatal(err)
	}
	gitT(t, dir, "add", name)
	gitT(t, dir, "commit", "-m", name)
}

// newOriginAndClone は bare の origin と、リポジトリの本体に見立てた clone を作る。
func newOriginAndClone(t *testing.T) (origin, clone fspath.Abs) {
	t.Helper()
	isolate(t)
	root := t.TempDir()
	originDir := filepath.Join(root, "origin.git")
	cloneDir := filepath.Join(root, "clone")
	gitT(t, root, "init", "--bare", "-b", "main", originDir)
	gitT(t, root, "init", "-b", "main", cloneDir)
	gitT(t, cloneDir, "remote", "add", "origin", originDir)
	commitFile(t, cloneDir, "README")
	gitT(t, cloneDir, "push", "-u", "origin", "main")
	gitT(t, cloneDir, "remote", "set-head", "origin", "main")
	o, err := fspath.NewAbs(originDir)
	if err != nil {
		t.Fatal(err)
	}
	c, err := fspath.NewAbs(cloneDir)
	if err != nil {
		t.Fatal(err)
	}
	return o, c
}

func name(t *testing.T, s string) branch.Name {
	t.Helper()
	n, err := branch.NewName(s)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func ghReturning(s string) func(context.Context, fspath.Abs) (string, error) {
	return func(context.Context, fspath.Abs) (string, error) { return s, nil }
}

func TestDefaultBranchFromSymbolicRef(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	g.gh = func(context.Context, fspath.Abs) (string, error) {
		t.Error("gh を呼んではいけない")
		return "", errors.New("unexpected")
	}
	got, err := g.DefaultBranch(context.Background(), clone)
	if err != nil {
		t.Fatal(err)
	}
	if got.String() != "main" {
		t.Fatalf("got %q", got)
	}
}

func TestDefaultBranchFallsBackToGh(t *testing.T) {
	_, clone := newOriginAndClone(t)
	gitT(t, clone.String(), "remote", "set-head", "origin", "-d")
	g := New()
	g.gh = ghReturning("trunk\n")
	got, err := g.DefaultBranch(context.Background(), clone)
	if err != nil {
		t.Fatal(err)
	}
	if got.String() != "trunk" {
		t.Fatalf("got %q", got)
	}
}

func TestDefaultBranchNone(t *testing.T) {
	_, clone := newOriginAndClone(t)
	gitT(t, clone.String(), "remote", "set-head", "origin", "-d")
	g := New()
	g.gh = func(context.Context, fspath.Abs) (string, error) { return "", errors.New("gh がない") }
	if _, err := g.DefaultBranch(context.Background(), clone); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("got %v", err)
	}
	g.gh = ghReturning("")
	if _, err := g.DefaultBranch(context.Background(), clone); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("gh が空のとき: got %v", err)
	}
}

func TestBranchExists(t *testing.T) {
	_, clone := newOriginAndClone(t)
	gitT(t, clone.String(), "branch", "local-only")
	gitT(t, clone.String(), "push", "origin", "main:remote-only")
	g := New()
	cases := map[string]bool{"local-only": true, "remote-only": true, "main": true, "nope": false}
	for b, want := range cases {
		got, err := g.BranchExists(context.Background(), clone, name(t, b))
		if err != nil {
			t.Fatalf("%s: %v", b, err)
		}
		if got != want {
			t.Errorf("%s: got %v want %v", b, got, want)
		}
	}
}

func TestRemoteBranches(t *testing.T) {
	_, clone := newOriginAndClone(t)
	gitT(t, clone.String(), "push", "origin", "main:feat/a")
	got, err := New().RemoteBranches(context.Background(), clone)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, b := range got {
		names = append(names, b.String())
	}
	if strings.Join(names, ",") != "feat/a,main" {
		t.Fatalf("got %v", names)
	}
}

func TestWorktreeAddAndSwitch(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	wt, err := fspath.NewAbs(filepath.Join(t.TempDir(), "wt"))
	if err != nil {
		t.Fatal(err)
	}
	if err := g.AddDetachedWorktree(ctx, clone, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	if got := gitT(t, wt.String(), "branch", "--show-current"); got != "" {
		t.Fatalf("detached のはずが %q", got)
	}
	if err := g.SwitchCreate(ctx, wt, name(t, "feat/x")); err != nil {
		t.Fatal(err)
	}
	if got := gitT(t, wt.String(), "branch", "--show-current"); got != "feat/x" {
		t.Fatalf("worktree のブランチ: %q", got)
	}
	if got := gitT(t, clone.String(), "branch", "--show-current"); got != "main" {
		t.Fatalf("本体のブランチが変わった: %q", got)
	}
}

func TestDetachThenDeleteBranch(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	wt, err := fspath.NewAbs(filepath.Join(t.TempDir(), "wt"))
	if err != nil {
		t.Fatal(err)
	}
	if err := g.AddDetachedWorktree(ctx, clone, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	if err := g.SwitchCreate(ctx, wt, name(t, "feat/x")); err != nil {
		t.Fatal(err)
	}

	// 作ったばかりのブランチから、origin/<base> の detached に戻す
	if err := g.Detach(ctx, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	if got := gitT(t, wt.String(), "branch", "--show-current"); got != "" {
		t.Fatalf("detached のはずが %q", got)
	}
	if head, want := gitT(t, wt.String(), "rev-parse", "HEAD"), gitT(t, clone.String(), "rev-parse", "origin/main"); head != want {
		t.Fatalf("HEAD = %s, want origin/main %s", head, want)
	}
	// どの worktree も使っていないので消せ、同じ名前でもう一度作れる
	if ok, err := g.DeleteBranchIfMerged(ctx, clone, name(t, "feat/x"), name(t, "main")); err != nil || !ok {
		t.Fatalf("delete: %v %v", ok, err)
	}
	if err := g.SwitchCreate(ctx, wt, name(t, "feat/x")); err != nil {
		t.Fatalf("作り直し: %v", err)
	}
}

// dirtyDetachedWorktree は、追跡中の README を書き換え、新しいファイル new.txt を置いた detached の worktree を返す。
func dirtyDetachedWorktree(t *testing.T, g *Git, clone fspath.Abs) fspath.Abs {
	t.Helper()
	wt, err := fspath.NewAbs(filepath.Join(t.TempDir(), "wt"))
	if err != nil {
		t.Fatal(err)
	}
	if err := g.AddDetachedWorktree(context.Background(), clone, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	for f, body := range map[string]string{"README": "書きかけ", "new.txt": "新しい"} {
		if err := os.WriteFile(filepath.Join(wt.String(), f), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return wt
}

// requireUncommittedKept は dirtyDetachedWorktree が書いた変更が、どちらも残っていることを確かめる。
func requireUncommittedKept(t *testing.T, wt fspath.Abs) {
	t.Helper()
	for f, want := range map[string]string{"README": "書きかけ", "new.txt": "新しい"} {
		if b, err := os.ReadFile(filepath.Join(wt.String(), f)); err != nil || string(b) != want {
			t.Errorf("%s = %q, %v, want %q", f, b, err, want)
		}
	}
}

// ブランチを切る前にシェルで編集していても、その変更を持ったままブランチに移る。
func TestSwitchCreateKeepsUncommitted(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	wt := dirtyDetachedWorktree(t, g, clone)

	if err := g.SwitchCreate(context.Background(), wt, name(t, "align-url")); err != nil {
		t.Fatal(err)
	}
	requireUncommittedKept(t, wt)
	if head := gitT(t, wt.String(), "symbolic-ref", "HEAD"); head != "refs/heads/align-url" {
		t.Errorf("HEAD = %q", head)
	}
}

// ブランチを切ったあとの保存に失敗して取り消すとき、HEAD も中身も動かさず、同じ名前でやり直せる。
func TestUndoSwitchCreateKeepsWork(t *testing.T) {
	for title, moveBase := range map[string]bool{
		"origin/<base> はそのまま":             false,
		"origin/<base> が進み、未コミットの変更とぶつかる": true,
	} {
		t.Run(title, func(t *testing.T) {
			_, clone := newOriginAndClone(t)
			g := New()
			ctx := context.Background()
			wt := dirtyDetachedWorktree(t, g, clone)
			br := name(t, "align-url")
			commitFile(t, wt.String(), "committed.txt")
			if moveBase {
				if err := os.WriteFile(filepath.Join(clone.String(), "README"), []byte("origin の変更"), 0o644); err != nil {
					t.Fatal(err)
				}
				gitT(t, clone.String(), "commit", "-am", "move")
				gitT(t, clone.String(), "push", "origin", "main")
			}
			commit := gitT(t, wt.String(), "rev-parse", "HEAD")
			status := gitT(t, wt.String(), "status", "--porcelain")
			if err := g.SwitchCreate(ctx, wt, br); err != nil {
				t.Fatal(err)
			}

			if err := g.UndoSwitchCreate(ctx, wt, br); err != nil {
				t.Fatal(err)
			}
			if got := gitT(t, wt.String(), "rev-parse", "HEAD"); got != commit {
				t.Errorf("HEAD = %s, want %s", got, commit)
			}
			if got := gitT(t, wt.String(), "branch", "--show-current"); got != "" {
				t.Errorf("detached のはずが %q", got)
			}
			if got := gitT(t, wt.String(), "status", "--porcelain"); got != status {
				t.Errorf("status = %q, want %q", got, status)
			}
			requireUncommittedKept(t, wt)
			if _, err := os.Stat(filepath.Join(wt.String(), "committed.txt")); err != nil {
				t.Errorf("コミットしたファイルが消えた: %v", err)
			}
			if exists, err := g.BranchExists(ctx, clone, br); err != nil || exists {
				t.Errorf("BranchExists = %v, %v", exists, err)
			}
			if err := g.SwitchCreate(ctx, wt, br); err != nil {
				t.Errorf("作り直し: %v", err)
			}
		})
	}
}

// worktree が思っているブランチにいなければ、何も変えない。
func TestUndoSwitchCreateOnOtherBranch(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	wt := dirtyDetachedWorktree(t, g, clone)
	br, other := name(t, "align-url"), name(t, "other")
	gitT(t, clone.String(), "branch", br.String())

	if err := g.UndoSwitchCreate(ctx, wt, br); err == nil {
		t.Error("detached なのにエラーにならない")
	}
	if err := g.SwitchCreate(ctx, wt, other); err != nil {
		t.Fatal(err)
	}
	if err := g.UndoSwitchCreate(ctx, wt, br); err == nil {
		t.Error("別のブランチにいるのにエラーにならない")
	}
	if got := gitT(t, wt.String(), "branch", "--show-current"); got != other.String() {
		t.Errorf("ブランチ = %q", got)
	}
	if exists, err := g.BranchExists(ctx, clone, br); err != nil || !exists {
		t.Errorf("align-url を消した: %v, %v", exists, err)
	}
}

func TestDirtiness(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	wt, err := fspath.NewAbs(filepath.Join(t.TempDir(), "wt"))
	if err != nil {
		t.Fatal(err)
	}
	if err := g.AddDetachedWorktree(ctx, clone, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	if err := g.SwitchCreate(ctx, wt, name(t, "feat/x")); err != nil {
		t.Fatal(err)
	}
	if d, err := g.Dirtiness(ctx, wt); err != nil || !d.IsClean() {
		t.Fatalf("最初は clean のはず: %+v %v", d, err)
	}

	if err := os.WriteFile(filepath.Join(wt.String(), "new.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	d, err := g.Dirtiness(ctx, wt)
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Uncommitted) != 1 || d.Unpushed != 0 {
		t.Fatalf("新規ファイル: %+v", d)
	}

	gitT(t, wt.String(), "add", "new.txt")
	gitT(t, wt.String(), "commit", "-m", "new")
	d, err = g.Dirtiness(ctx, wt)
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Uncommitted) != 0 || d.Unpushed != 1 {
		t.Fatalf("コミット後: %+v", d)
	}

	gitT(t, wt.String(), "push", "origin", "feat/x")
	d, err = g.Dirtiness(ctx, wt)
	if err != nil {
		t.Fatal(err)
	}
	if !d.IsClean() {
		t.Fatalf("push 後: %+v", d)
	}
}

// ブランチを切る前にコミットしてしまっても、閉じるときに気づけるよう数える。
func TestDirtinessCountsDetachedCommits(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	wt, err := fspath.NewAbs(filepath.Join(t.TempDir(), "wt"))
	if err != nil {
		t.Fatal(err)
	}
	if err := g.AddDetachedWorktree(ctx, clone, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	if d, err := g.Dirtiness(ctx, wt); err != nil || !d.IsClean() {
		t.Fatalf("最初は clean のはず: %+v %v", d, err)
	}
	commitFile(t, wt.String(), "extra")
	if d, err := g.Dirtiness(ctx, wt); err != nil || len(d.Uncommitted) != 0 || d.Unpushed != 1 {
		t.Fatalf("コミット後: %+v %v", d, err)
	}
}

func TestDeleteBranchIfMerged(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()

	gitT(t, clone.String(), "branch", "merged")
	ok, err := g.DeleteBranchIfMerged(ctx, clone, name(t, "merged"), name(t, "main"))
	if err != nil || !ok {
		t.Fatalf("got %v %v", ok, err)
	}
	if exists, _ := g.BranchExists(ctx, clone, name(t, "merged")); exists {
		t.Fatal("消えていない")
	}

	gitT(t, clone.String(), "switch", "-c", "unmerged")
	commitFile(t, clone.String(), "extra")
	gitT(t, clone.String(), "switch", "main")
	ok, err = g.DeleteBranchIfMerged(ctx, clone, name(t, "unmerged"), name(t, "main"))
	if err != nil || ok {
		t.Fatalf("got %v %v", ok, err)
	}
	if exists, _ := g.BranchExists(ctx, clone, name(t, "unmerged")); !exists {
		t.Fatal("残っていない")
	}
}

func TestRemoveWorktree(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	wt, err := fspath.NewAbs(filepath.Join(t.TempDir(), "wt"))
	if err != nil {
		t.Fatal(err)
	}
	if err := g.AddDetachedWorktree(ctx, clone, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wt.String(), "dirty"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitT(t, wt.String(), "add", "dirty")
	if err := g.RemoveWorktree(ctx, clone, wt, false); err == nil {
		t.Fatal("force なしで未コミットがあるのに消せた")
	}
	if err := g.RemoveWorktree(ctx, clone, wt, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(wt.String()); !os.IsNotExist(err) {
		t.Fatalf("残っている: %v", err)
	}
}

func TestDeleteBranchIfMergedIgnoresSameNamedTag(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	gitT(t, clone.String(), "tag", "feat") // origin/main と同じ位置のタグ
	gitT(t, clone.String(), "switch", "-c", "feat")
	commitFile(t, clone.String(), "extra")
	gitT(t, clone.String(), "switch", "main")
	ok, err := g.DeleteBranchIfMerged(ctx, clone, name(t, "feat"), name(t, "main"))
	if err != nil || ok {
		t.Fatalf("got %v %v", ok, err)
	}
	if got := gitT(t, clone.String(), "rev-parse", "--verify", "refs/heads/feat"); got == "" {
		t.Fatal("ブランチが消えた")
	}
}

func TestDeleteBranchIfMergedKeepsBase(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	gitT(t, clone.String(), "switch", "-c", "other")
	ok, err := g.DeleteBranchIfMerged(context.Background(), clone, name(t, "main"), name(t, "main"))
	if err != nil || ok {
		t.Fatalf("got %v %v", ok, err)
	}
	if exists, _ := g.BranchExists(context.Background(), clone, name(t, "main")); !exists {
		t.Fatal("base が消えた")
	}
}

// worktreeOnBranchThenRemoveDir は feat/x の worktree を作り、コミットを 1 つ積んでから worktree のディレクトリを消す。
func worktreeOnBranchThenRemoveDir(t *testing.T, clone fspath.Abs) fspath.Abs {
	t.Helper()
	g := New()
	ctx := context.Background()
	wt, err := fspath.NewAbs(filepath.Join(t.TempDir(), "wt"))
	if err != nil {
		t.Fatal(err)
	}
	if err := g.AddDetachedWorktree(ctx, clone, wt, name(t, "main")); err != nil {
		t.Fatal(err)
	}
	if err := g.SwitchCreate(ctx, wt, name(t, "feat/x")); err != nil {
		t.Fatal(err)
	}
	commitFile(t, wt.String(), "new.txt")
	if err := os.RemoveAll(wt.String()); err != nil {
		t.Fatal(err)
	}
	return wt
}

func TestBranchDirtinessWithoutWorktree(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	worktreeOnBranchThenRemoveDir(t, clone)

	d, err := g.BranchDirtiness(ctx, clone, name(t, "feat/x"))
	if err != nil {
		t.Fatal(err)
	}
	if d.Uncommitted == nil || len(d.Uncommitted) != 0 || d.Unpushed != 1 {
		t.Fatalf("worktree が無くても未 push を数えるはず: %+v", d)
	}

	gitT(t, clone.String(), "push", "origin", "feat/x")
	if d, err := g.BranchDirtiness(ctx, clone, name(t, "feat/x")); err != nil || !d.IsClean() {
		t.Fatalf("push 後: %+v %v", d, err)
	}

	if d, err := g.BranchDirtiness(ctx, clone, name(t, "nope")); err != nil || !d.IsClean() {
		t.Fatalf("ブランチが無ければ 0: %+v %v", d, err)
	}
}

func TestPruneWorktreesThenDeleteBranch(t *testing.T) {
	_, clone := newOriginAndClone(t)
	g := New()
	ctx := context.Background()
	worktreeOnBranchThenRemoveDir(t, clone)
	gitT(t, clone.String(), "push", "origin", "feat/x:main")
	gitT(t, clone.String(), "fetch", "origin")

	if err := g.PruneWorktrees(ctx, clone); err != nil {
		t.Fatal(err)
	}
	// 登録が残っていると branch -D は断られる
	ok, err := g.DeleteBranchIfMerged(ctx, clone, name(t, "feat/x"), name(t, "main"))
	if err != nil || !ok {
		t.Fatalf("got %v %v", ok, err)
	}
}

func TestDeleteBranchIfMergedMissingBranch(t *testing.T) {
	_, clone := newOriginAndClone(t)
	// 前の Close がブランチを消したあとで失敗し、やり直したとき
	ok, err := New().DeleteBranchIfMerged(context.Background(), clone, name(t, "gone"), name(t, "main"))
	if err != nil || ok {
		t.Fatalf("消し済みとして扱うはず: %v %v", ok, err)
	}
}

func TestRunSucceedsWhenChildHoldsOutput(t *testing.T) {
	isolate(t)
	pidFile := filepath.Join(t.TempDir(), "pid")
	t.Cleanup(func() {
		if b, err := os.ReadFile(pidFile); err == nil { //nolint:gosec // テスト用の一時ディレクトリ
			if pid, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil {
				_ = syscall.Kill(pid, syscall.SIGKILL)
			}
		}
	})
	// git は 0 で終わるが、子(ssh の ControlPersist のようなもの)が出力を持ったまま残る。
	// 子は長く残し、WaitDelay(2s)との差を大きくとって、負荷の高い -race でも揺れないようにする
	start := time.Now()
	out, _, err := run(context.Background(), "-c", "alias.hold=!sleep 60 & echo $! > '"+pidFile+"'; echo ok", "hold")
	if err != nil {
		t.Fatalf("成功した git をエラーにした: %v", err)
	}
	if strings.TrimSpace(out) != "ok" {
		t.Fatalf("out = %q", out)
	}
	if d := time.Since(start); d > 30*time.Second {
		t.Fatalf("子が出力を閉じるまで待った: %v", d)
	}
}
