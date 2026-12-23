package reposcan

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

// newRoot はユーザーの git の設定を切り離して、実パスにした置き場所を作る。
func newRoot(t *testing.T) string {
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
	// macOS の t.TempDir() はシンボリックリンクの下なので、期待値は実パスで組む
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func gitT(t *testing.T, args ...string) {
	t.Helper()
	if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func initRepo(t *testing.T, dir string) {
	t.Helper()
	gitT(t, "init", "-q", "-b", "main", dir)
	gitT(t, "-C", dir, "remote", "add", "origin", "https://example.com/o/r.git")
}

func abs(t *testing.T, path string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(path)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func scan(t *testing.T, skip fspath.Abs, roots ...string) []repo.Candidate {
	t.Helper()
	as := make([]fspath.Abs, len(roots))
	for i, r := range roots {
		as[i] = abs(t, r)
	}
	got, err := Scanner{}.Scan(context.Background(), as, skip)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func dirs(cs []repo.Candidate) []string {
	out := []string{}
	for _, c := range cs {
		out = append(out, c.Dir.String())
	}
	return out
}

func wantDirs(t *testing.T, got []repo.Candidate, want ...string) {
	t.Helper()
	if !slices.Equal(dirs(got), want) {
		t.Fatalf("dirs = %q, want %q", dirs(got), want)
	}
}

func TestScanFindsReposWithOrigin(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))
	gitT(t, "init", "-q", filepath.Join(root, "b"))
	initRepo(t, filepath.Join(root, "my app"))

	got := scan(t, fspath.Abs{}, root)

	wantDirs(t, got, filepath.Join(root, "a"), filepath.Join(root, "b"), filepath.Join(root, "my app"))
	want := []repo.Problem{repo.ProblemNone, repo.ProblemNoOrigin, repo.ProblemBadName}
	for i, c := range got {
		if c.Problem != want[i] {
			t.Errorf("%s: problem = %q, want %q", c.Dir, c.Problem, want[i])
		}
	}
}

func TestScanStopsAtRepoAndDepth(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))
	initRepo(t, filepath.Join(root, "a", "nested"))
	initRepo(t, filepath.Join(root, "1", "2", "3", "r"))
	initRepo(t, filepath.Join(root, "1", "2", "3", "4", "r"))
	initRepo(t, filepath.Join(root, ".cache", "r"))

	got := scan(t, fspath.Abs{}, root)

	wantDirs(t, got, filepath.Join(root, "1", "2", "3", "r"), filepath.Join(root, "a"))
}

func TestScanSkipsWorkspaceRootAndLinkedWorktrees(t *testing.T) {
	root := newRoot(t)
	a := filepath.Join(root, "a")
	initRepo(t, a)
	gitT(t, "-C", a, "commit", "-q", "--allow-empty", "-m", "init")
	gitT(t, "-C", a, "worktree", "add", "-q", "--detach", filepath.Join(root, "wt"))
	initRepo(t, filepath.Join(root, "work", "task", "r"))

	// 置き場所と大文字小文字が違っても同じフォルダとみなす
	got := scan(t, abs(t, filepath.Join(root, "WORK")), root)

	wantDirs(t, got, a)
}

func TestScanResolvesSymlinks(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))
	initRepo(t, filepath.Join(root, "work", "r"))
	link := filepath.Join(newRoot(t), "link")
	if err := os.Symlink(root, link); err != nil {
		t.Skip("シンボリックリンクを作れない")
	}

	got := scan(t, abs(t, filepath.Join(link, "work")), link, root)

	wantDirs(t, got, filepath.Join(root, "a"))
	if got[0].Path.String() != filepath.Join(root, "a") {
		t.Fatalf("path = %q", got[0].Path)
	}
}

func TestScanDedupesOverlappingRoots(t *testing.T) {
	root := newRoot(t)
	sub := filepath.Join(root, "sub")
	initRepo(t, filepath.Join(sub, "r"))
	initRepo(t, filepath.Join(root, "z"))

	got := scan(t, fspath.Abs{}, sub, root)

	wantDirs(t, got, filepath.Join(sub, "r"), filepath.Join(root, "z"))
}

func TestScanSkipsMissingRoot(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))

	got := scan(t, fspath.Abs{}, filepath.Join(root, "missing"), root)

	wantDirs(t, got, filepath.Join(root, "a"))
}

func TestScanUnreadableFolder(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))
	locked := filepath.Join(root, "locked")
	if err := os.Mkdir(locked, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(locked, 0o755) })
	if _, err := os.ReadDir(locked); err == nil {
		t.Skip("権限のないフォルダを作れない")
	}

	// 途中の読めないフォルダは飛ばす
	wantDirs(t, scan(t, fspath.Abs{}, root), filepath.Join(root, "a"))

	// 置き場所そのものが読めないのはエラー
	_, err := Scanner{}.Scan(context.Background(), []fspath.Abs{abs(t, locked)}, fspath.Abs{})
	if !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("Scan err = %v", err)
	}
	exists, _, err := Scanner{}.Count(context.Background(), abs(t, locked))
	if !exists || !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("Count = %v, %v", exists, err)
	}
}

func TestScanStopsWhenCanceled(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	_, err := Scanner{}.Scan(ctx, []fspath.Abs{abs(t, root)}, fspath.Abs{})

	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
}

func TestCount(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))
	gitT(t, "init", "-q", filepath.Join(root, "b"))
	initRepo(t, filepath.Join(root, "my app"))
	file := filepath.Join(root, "file")
	if err := os.WriteFile(file, nil, 0o644); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		root   string
		exists bool
		repos  int
	}{
		{root, true, 3},
		{filepath.Join(root, "missing"), false, 0},
		{file, false, 0},
	}
	for _, tt := range tests {
		exists, repos, err := Scanner{}.Count(context.Background(), abs(t, tt.root))
		if err != nil || exists != tt.exists || repos != tt.repos {
			t.Errorf("Count(%s) = %v, %d, %v; want %v, %d", tt.root, exists, repos, err, tt.exists, tt.repos)
		}
	}
}

func TestScanSkipsRepoGitCannotRead(t *testing.T) {
	root := newRoot(t)
	initRepo(t, filepath.Join(root, "a"))
	broken := filepath.Join(root, "b")
	initRepo(t, broken)
	if err := os.WriteFile(filepath.Join(broken, ".git", "config"), []byte("[broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	initRepo(t, filepath.Join(root, "c"))

	got := scan(t, fspath.Abs{}, root)

	wantDirs(t, got, filepath.Join(root, "a"), filepath.Join(root, "c"))
}

func TestScanDoesNotReadOuterRepoOrigin(t *testing.T) {
	outer := newRoot(t)
	initRepo(t, outer)
	root := filepath.Join(outer, "root")
	if err := os.MkdirAll(filepath.Join(root, "empty", ".git"), 0o755); err != nil {
		t.Fatal(err)
	}

	got := scan(t, fspath.Abs{}, root)

	wantDirs(t, got, filepath.Join(root, "empty"))
	if got[0].Problem != repo.ProblemNoOrigin {
		t.Fatalf("problem = %q, want %q", got[0].Problem, repo.ProblemNoOrigin)
	}
}
