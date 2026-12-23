package workspacedir

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

func abs(t *testing.T, p string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(p)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func wsName(t *testing.T, s string) workspace.Name {
	t.Helper()
	n, err := workspace.NewName(s)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func mkdir(t *testing.T, p string) {
	t.Helper()
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestScanWorkspaces(t *testing.T) {
	base := t.TempDir()
	realGhq := filepath.Join(base, "real-ghq")
	mkdir(t, filepath.Join(realGhq, "github.com", "o", "a"))
	mkdir(t, filepath.Join(realGhq, "github.com", "o", "b"))
	outside := filepath.Join(base, "outside")
	mkdir(t, outside)
	// リポジトリの置き場所自体がシンボリックリンク越し
	linkedGhq := filepath.Join(base, "ghq")
	if err := os.Symlink(realGhq, linkedGhq); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}

	root := filepath.Join(base, "workspaces")
	ws := filepath.Join(root, "work")
	mkdir(t, ws)
	mkdir(t, filepath.Join(root, "empty"))
	if err := os.WriteFile(filepath.Join(root, "stray.txt"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	// 実パスで張ったリンクと、リポジトリの置き場所の側のパスで張ったリンク
	if err := os.Symlink(filepath.Join(realGhq, "github.com", "o", "a"), filepath.Join(ws, "a")); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}
	if err := os.Symlink(filepath.Join(linkedGhq, "github.com", "o", "b"), filepath.Join(ws, "b")); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(ws, "out")); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}
	if err := os.WriteFile(filepath.Join(ws, "file.txt"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	mkdir(t, filepath.Join(ws, "tasks"))

	got, err := Dirs{}.Scan(context.Background(), abs(t, root), []fspath.Abs{abs(t, linkedGhq)})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("got %+v", got)
	}
	byName := map[string]workspace.Workspace{}
	for _, w := range got {
		byName[w.Name.String()] = w
	}
	w := byName["work"]
	realA, err := filepath.EvalSymlinks(filepath.Join(realGhq, "github.com", "o", "a"))
	if err != nil {
		t.Fatal(err)
	}
	realB := filepath.Join(filepath.Dir(realA), "b")
	if len(w.Repos) != 2 || w.Repos[0].String() != realA || w.Repos[1].String() != realB {
		t.Fatalf("repos: %v", w.Repos)
	}
	if w.Dir.String() != ws {
		t.Fatalf("dir: %v", w.Dir)
	}
	if e, ok := byName["empty"]; !ok || len(e.Repos) != 0 {
		t.Fatalf("empty: %+v", e)
	}
}

// ワークスペースの置き場所をリポジトリの置き場所と同じにしても、リポジトリ(.git がディレクトリでもファイルでも)はワークスペースにしない
func TestScanSkipsRepositories(t *testing.T) {
	root := t.TempDir()
	mkdir(t, filepath.Join(root, "repo", ".git"))
	mkdir(t, filepath.Join(root, "linked-worktree"))
	if err := os.WriteFile(filepath.Join(root, "linked-worktree", ".git"), []byte("gitdir: /x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mkdir(t, filepath.Join(root, "work"))

	got, err := Dirs{}.Scan(context.Background(), abs(t, root), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Name.String() != "work" {
		t.Fatalf("got %+v, want only work", got)
	}
}

func TestScanMissingRootIsEmpty(t *testing.T) {
	got, err := Dirs{}.Scan(context.Background(), abs(t, filepath.Join(t.TempDir(), "none")), []fspath.Abs{abs(t, t.TempDir())})
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("got %#v %v", got, err)
	}
}

func TestCreateWorkspaceDir(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	var d Dirs
	dir, err := d.Create(context.Background(), abs(t, root), wsName(t, "work"))
	if err != nil {
		t.Fatal(err)
	}
	if dir.String() != filepath.Join(root, "work") {
		t.Fatalf("got %v", dir)
	}
	if fi, err := os.Stat(dir.String()); err != nil || !fi.IsDir() {
		t.Fatalf("作られていない: %v", err)
	}
	if _, err := d.Create(context.Background(), abs(t, root), wsName(t, "work")); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("got %v", err)
	}
}

func TestExistsAndRemoveAll(t *testing.T) {
	base := t.TempDir()
	var d Dirs
	dir := abs(t, filepath.Join(base, "x"))
	ctx := context.Background()
	if ok, err := d.Exists(ctx, dir); err != nil || ok {
		t.Fatalf("無いはず: %v %v", ok, err)
	}
	mkdir(t, filepath.Join(dir.String(), "sub"))
	if ok, err := d.Exists(ctx, dir); err != nil || !ok {
		t.Fatalf("あるはず: %v %v", ok, err)
	}
	if err := d.RemoveAll(ctx, dir); err != nil {
		t.Fatal(err)
	}
	if ok, _ := d.Exists(ctx, dir); ok {
		t.Fatal("消えていない")
	}
	if err := d.RemoveAll(ctx, dir); err != nil {
		t.Fatalf("無いものを消してもエラーにしない: %v", err)
	}
}

func TestScanWithMissingRepoRoot(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	mkdir(t, filepath.Join(root, "work"))
	got, err := Dirs{}.Scan(context.Background(), abs(t, root), []fspath.Abs{abs(t, filepath.Join(t.TempDir(), "no-repos"))})
	if err != nil || len(got) != 1 || len(got[0].Repos) != 0 {
		t.Fatalf("got %+v %v", got, err)
	}
}

func TestScanSkipsUnreadableWorkspace(t *testing.T) {
	root := t.TempDir()
	mkdir(t, filepath.Join(root, "ok"))
	locked := filepath.Join(root, "locked")
	mkdir(t, locked)
	if err := os.Chmod(locked, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(locked, 0o755) }) //nolint:gosec // TempDir を消せるよう戻す
	if _, err := os.ReadDir(locked); err == nil {
		t.Skip("権限で読めなくできない(root で動いている)")
	}

	got, err := Dirs{}.Scan(context.Background(), abs(t, root), []fspath.Abs{abs(t, t.TempDir())})
	if err != nil {
		t.Fatalf("読めないワークスペースで止まった: %v", err)
	}
	if len(got) != 1 || got[0].Name.String() != "ok" {
		t.Fatalf("got %+v", got)
	}
}

func TestScanTakesLinksUnderAnyRepoRoot(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	rootA, rootB, outside := filepath.Join(base, "a"), filepath.Join(base, "b"), filepath.Join(base, "outside")
	for _, p := range []string{filepath.Join(rootA, "x"), filepath.Join(rootB, "o", "y"), filepath.Join(outside, "z")} {
		mkdir(t, p)
	}
	root := filepath.Join(base, "workspaces")
	ws := filepath.Join(root, "work")
	linkWorkspace(t, ws, filepath.Join(rootA, "x"), "x")
	linkWorkspace(t, ws, filepath.Join(rootB, "o", "y"), "y")
	linkWorkspace(t, ws, filepath.Join(outside, "z"), "z")
	// 無い置き場所は飛ばす
	missing := filepath.Join(base, "missing")

	got, err := Dirs{}.Scan(context.Background(), abs(t, root), []fspath.Abs{abs(t, missing), abs(t, rootA), abs(t, rootB)})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("got %+v", got)
	}
	repos := got[0].Repos
	if len(repos) != 2 || repos[0].String() != filepath.Join(rootA, "x") || repos[1].String() != filepath.Join(rootB, "o", "y") {
		t.Fatalf("repos: %v", repos)
	}
}

// linkWorkspace は dir の中に、target へのシンボリックリンクを names の数だけ作る。
func linkWorkspace(t *testing.T, dir, target string, names ...string) {
	t.Helper()
	mkdir(t, dir)
	for _, n := range names {
		if err := os.Symlink(target, filepath.Join(dir, n)); err != nil {
			t.Skipf("シンボリックリンクを作れない: %v", err)
		}
	}
}

func TestRemoveIfOnlyLinks(t *testing.T) {
	base := t.TempDir()
	target := filepath.Join(base, "ghq", "repo")
	mkdir(t, target)
	dir := filepath.Join(base, "ws", "alpha")
	linkWorkspace(t, dir, target, "a", "b")
	mkdir(t, filepath.Join(dir, "tasks"))

	ok, err := Dirs{}.RemoveIfOnlyLinks(context.Background(), abs(t, dir))
	if err != nil || !ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if _, err := os.Lstat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("dir remains: %v", err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("リンクの行き先が消えた: %v", err)
	}
}

func TestRemoveIfOnlyLinksKeepsOtherFiles(t *testing.T) {
	base := t.TempDir()
	target := filepath.Join(base, "repo")
	mkdir(t, target)
	dir := filepath.Join(base, "alpha")
	linkWorkspace(t, dir, target, "a")
	if err := os.WriteFile(filepath.Join(dir, "notes.md"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	ok, err := Dirs{}.RemoveIfOnlyLinks(context.Background(), abs(t, dir))
	if err != nil || ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "a")); err != nil {
		t.Fatalf("リンクが消えた: %v", err)
	}
}

func TestRemoveIfOnlyLinksKeepsNonEmptyTasks(t *testing.T) {
	base := t.TempDir()
	target := filepath.Join(base, "repo")
	mkdir(t, target)
	dir := filepath.Join(base, "alpha")
	linkWorkspace(t, dir, target, "a")
	mkdir(t, filepath.Join(dir, "tasks", "x"))

	ok, err := Dirs{}.RemoveIfOnlyLinks(context.Background(), abs(t, dir))
	if err != nil || ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "a")); err != nil {
		t.Fatalf("リンクが消えた: %v", err)
	}
}

func TestRemoveIfOnlyLinksMissing(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nope")
	ok, err := Dirs{}.RemoveIfOnlyLinks(context.Background(), abs(t, dir))
	if err != nil || !ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
}

func TestRemoveIfOnlyLinksKeepsSymlinkedDir(t *testing.T) {
	base := t.TempDir()
	target := filepath.Join(base, "repo")
	mkdir(t, target)
	// 行き先は、リンクと空の tasks/ だけ(dir そのものなら消してよい中身)
	realDir := filepath.Join(base, "realDir")
	linkWorkspace(t, realDir, target, "a")
	mkdir(t, filepath.Join(realDir, "tasks"))
	dir := filepath.Join(base, "alpha")
	if err := os.Symlink(realDir, dir); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}

	ok, err := Dirs{}.RemoveIfOnlyLinks(context.Background(), abs(t, dir))
	if err != nil || ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if _, err := os.Lstat(dir); err != nil {
		t.Fatalf("dir のリンクが消えた: %v", err)
	}
	for _, p := range []string{filepath.Join(realDir, "a"), filepath.Join(realDir, "tasks")} {
		if _, err := os.Lstat(p); err != nil {
			t.Fatalf("リンクの行き先の中身が消えた: %v", err)
		}
	}
}

func TestEnsureDir(t *testing.T) {
	ctx := context.Background()
	base, err := fspath.NewAbs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var d Dirs

	dir := base.Join("a", "b")
	for range 2 { // 無ければ作り、あれば何もしない
		if err := d.EnsureDir(ctx, dir); err != nil {
			t.Fatal(err)
		}
		if info, err := os.Stat(dir.String()); err != nil || !info.IsDir() {
			t.Fatalf("ディレクトリが無い: %v", err)
		}
	}

	file := base.Join("file")
	if err := os.WriteFile(file.String(), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := d.EnsureDir(ctx, file); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("ファイルを指定: err = %v, want ErrConflict", err)
	}
}
