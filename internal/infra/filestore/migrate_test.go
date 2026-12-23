package filestore_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/fspathtest"
	"github.com/kukv/tsumugi/internal/infra/filestore"
)

// v1State は前の版(リポジトリを github.com/<owner>/<name> で持つ)の state.json。
var v1State = jsonPaths(`{"version":1,"imported":true,` +
	`"workspaces":[{"name":"main","dir":"/w/main","repos":["github.com/kukv/tsumugi"]}],` +
	`"tasks":[{"id":"019b4a10-0000-7000-8000-000000000001","workspace":"main","name":"fix/login","branch":"fix/login",` +
	`"dir":"/w/main/tasks/fix-login","mode":"orchestrated",` +
	`"orchestrator":{"id":"019b4a10-0000-7000-8000-000000000003","role":"orchestrator","name":"orchestrator","worktree":"/w/main/tasks/fix-login"},` +
	`"agents":[{"id":"019b4a10-0000-7000-8000-000000000002","name":"tsumugi","repo":"github.com/kukv/tsumugi","repoDir":"/ghq/github.com/kukv/tsumugi",` +
	`"worktree":"/w/main/tasks/fix-login/tsumugi","branch":"fix/login","base":"main"}],` +
	`"checkouts":[{"name":"tsumugi","repo":"github.com/kukv/tsumugi","repoDir":"/ghq/github.com/kukv/tsumugi",` +
	`"worktree":"/w/main/tasks/fix-login/tsumugi","base":"main"}]}]}`)

func writeState(t *testing.T, dir, content string) string {
	t.Helper()
	path := filepath.Join(dir, "state.json")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func openWith(t *testing.T, dir string, legacyGhqRoot fspath.Abs) *filestore.Store {
	t.Helper()
	s, warning, err := filestore.Open(abs(t, dir), legacyGhqRoot)
	if err != nil {
		t.Fatal(err)
	}
	if warning != "" {
		t.Fatalf("警告が出た: %s", warning)
	}
	return s
}

func fileVersion(t *testing.T, path string) int {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Version int `json:"version"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	return v.Version
}

func TestOpenMigratesV1(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := writeState(t, dir, v1State)

	s := openWith(t, dir, abs(t, fspathtest.Path("/ghq")))

	want := fspathtest.Path("/ghq/github.com/kukv/tsumugi")
	tasks, err := s.Tasks().List(ctx)
	if err != nil || len(tasks) != 1 {
		t.Fatalf("List = %v, %v", tasks, err)
	}
	if got := tasks[0].Agents[0].Repo.String(); got != want {
		t.Errorf("エージェントの Repo = %q, want %q", got, want)
	}
	if got := tasks[0].Checkouts[0].Repo.String(); got != want {
		t.Errorf("チェックアウトの Repo = %q, want %q", got, want)
	}
	wss, err := s.Workspaces().List(ctx)
	if err != nil || len(wss) != 1 {
		t.Fatalf("Workspaces.List = %v, %v", wss, err)
	}
	if len(wss[0].Repos) != 1 || wss[0].Repos[0].String() != want {
		t.Errorf("ワークスペースの Repos = %v", wss[0].Repos)
	}
	backup, err := os.ReadFile(path + ".v1-backup")
	if err != nil {
		t.Fatal(err)
	}
	if string(backup) != v1State {
		t.Errorf("backup が元の中身と違う: %s", backup)
	}
	if v := fileVersion(t, path); v != 2 {
		t.Errorf("version = %d, want 2", v)
	}
	// 開き直しても同じに読める
	again, err := openWith(t, dir, fspath.Abs{}).Tasks().List(ctx)
	if err != nil || len(again) != 1 || again[0].Agents[0].Repo.String() != want {
		t.Fatalf("開き直し: %v, %v", again, err)
	}
}

// ghq root がシンボリックリンク越しでも、移行で書くリポジトリのパスは実パスにする(探して見つかるリポジトリと同じに区別する)
func TestOpenMigratesV1ResolvesSymlinks(t *testing.T) {
	ctx := context.Background()
	base := t.TempDir()
	realRepo := filepath.Join(base, "real-ghq", "github.com", "kukv", "tsumugi")
	if err := os.MkdirAll(realRepo, 0o750); err != nil {
		t.Fatal(err)
	}
	linked := filepath.Join(base, "ghq")
	if err := os.Symlink(filepath.Join(base, "real-ghq"), linked); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}
	want, err := filepath.EvalSymlinks(realRepo)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	writeState(t, dir, strings.ReplaceAll(v1State, `"repoDir":`+strings.TrimSuffix(jsonString(fspathtest.Path("/ghq")), `"`), `"repoDir":`+strings.TrimSuffix(jsonString(linked), `"`)))

	s := openWith(t, dir, abs(t, linked))

	tasks, err := s.Tasks().List(ctx)
	if err != nil || len(tasks) != 1 {
		t.Fatalf("List = %v, %v", tasks, err)
	}
	if got := tasks[0].Agents[0].Repo.String(); got != want {
		t.Errorf("エージェントの Repo = %q, want %q", got, want)
	}
	if got := tasks[0].Checkouts[0].Repo.String(); got != want {
		t.Errorf("チェックアウトの Repo = %q, want %q", got, want)
	}
	wss, err := s.Workspaces().List(ctx)
	if err != nil || len(wss) != 1 || len(wss[0].Repos) != 1 || wss[0].Repos[0].String() != want {
		t.Fatalf("ワークスペースの Repos = %v, %v", wss, err)
	}
}

func TestOpenMigratesV1WithoutGhqRoot(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := writeState(t, dir, v1State)

	s := openWith(t, dir, fspath.Abs{})

	wss, err := s.Workspaces().List(ctx)
	if err != nil || len(wss) != 1 {
		t.Fatalf("Workspaces.List = %v, %v", wss, err)
	}
	if len(wss[0].Repos) != 0 {
		t.Errorf("ワークスペースの Repos = %v, want 空", wss[0].Repos)
	}
	tasks, err := s.Tasks().List(ctx)
	if err != nil || len(tasks) != 1 {
		t.Fatalf("List = %v, %v", tasks, err)
	}
	if got := tasks[0].Agents[0].Repo.String(); got != fspathtest.Path("/ghq/github.com/kukv/tsumugi") {
		t.Errorf("エージェントの Repo = %q", got)
	}
	if _, err := os.Stat(path + ".v1-backup"); err != nil {
		t.Errorf("backup が無い: %v", err)
	}
	if v := fileVersion(t, path); v != 2 {
		t.Errorf("version = %d, want 2", v)
	}
}

func TestOpenMigratesV1OverwritesOldBackup(t *testing.T) {
	dir := t.TempDir()
	path := writeState(t, dir, v1State)
	if err := os.WriteFile(path+".v1-backup", []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	openWith(t, dir, abs(t, fspathtest.Path("/ghq")))
	backup, err := os.ReadFile(path + ".v1-backup")
	if err != nil || string(backup) != v1State {
		t.Fatalf("backup = %q, %v", backup, err)
	}
}

func TestOpenMigrateBackupFailureKeepsOriginal(t *testing.T) {
	dir := t.TempDir()
	path := writeState(t, dir, v1State)
	// backup の場所にディレクトリを置いて書けなくする
	if err := os.Mkdir(path+".v1-backup", 0o750); err != nil {
		t.Fatal(err)
	}
	if _, _, err := filestore.Open(abs(t, dir), abs(t, fspathtest.Path("/ghq"))); err == nil {
		t.Fatal("backup に失敗したのに開けた")
	}
	b, err := os.ReadFile(path)
	if err != nil || string(b) != v1State {
		t.Fatalf("元のファイルが変わった: %q, %v", b, err)
	}
}

func TestOpenKeepsV2(t *testing.T) {
	dir := t.TempDir()
	v2 := jsonPaths(`{"version":2,"imported":true,"workspaces":[{"name":"main","dir":"/w/main","repos":["/r/tsumugi"]}],"tasks":[]}`)
	path := writeState(t, dir, v2)

	s := openWith(t, dir, abs(t, fspathtest.Path("/ghq")))

	b, err := os.ReadFile(path)
	if err != nil || string(b) != v2 {
		t.Fatalf("書き換わった: %q, %v", b, err)
	}
	if _, err := os.Stat(path + ".v1-backup"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("backup ができた: %v", err)
	}
	wss, err := s.Workspaces().List(context.Background())
	if err != nil || len(wss) != 1 || wss[0].Repos[0].String() != fspathtest.Path("/r/tsumugi") {
		t.Fatalf("Workspaces.List = %v, %v", wss, err)
	}
}

func TestOpenFreshStartsAtV2(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openWith(t, dir, abs(t, fspathtest.Path("/ghq")))
	if err := s.Tasks().Save(ctx, newTask(t)); err != nil {
		t.Fatal(err)
	}
	if v := fileVersion(t, filepath.Join(dir, "state.json")); v != 2 {
		t.Errorf("version = %d, want 2", v)
	}
	if _, err := os.Stat(filepath.Join(dir, "state.json.v1-backup")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("backup ができた: %v", err)
	}
}

// repoDir の無い前の版の行は、本体の場所を作らず、ほかの壊れた行と同じに扱う。
func TestOpenMigratesV1WithoutRepoDirIsCorrupt(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	writeState(t, dir, jsonPaths(`{"version":1,"tasks":[{"id":"019b4a10-0000-7000-8000-000000000001","workspace":"main","name":"fix/login",`+
		`"dir":"/w/main/tasks/fix-login","mode":"solo","agents":[{"id":"019b4a10-0000-7000-8000-000000000002","name":"tsumugi",`+
		`"repo":"github.com/kukv/tsumugi","worktree":"/w/main/tasks/fix-login/tsumugi","branch":"fix/login","base":"main"}]}]}`))

	s := openWith(t, dir, abs(t, fspathtest.Path("/ghq")))

	_, err := s.Tasks().List(ctx)
	if err == nil {
		t.Fatal("repoDir の無い行を通した")
	}
	if errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("壊れた行が ErrNotFound になった: %v", err)
	}
}
