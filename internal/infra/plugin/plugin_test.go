package plugin

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

func abs(t *testing.T, p string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(p)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func fsOf(files map[string]string) fstest.MapFS {
	m := fstest.MapFS{}
	for k, v := range files {
		m[k] = &fstest.MapFile{Data: []byte(v)}
	}
	return m
}

func read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p) //nolint:gosec // テスト用の一時ディレクトリ
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func setup(t *testing.T) (dst, manifest fspath.Abs, dstDir string) {
	t.Helper()
	root := t.TempDir()
	dstDir = filepath.Join(root, "claude-plugin")
	return abs(t, dstDir), abs(t, filepath.Join(root, "claude-plugin.manifest.json")), dstDir
}

func TestInstallFresh(t *testing.T) {
	dst, manifest, dir := setup(t)
	fsys := fsOf(map[string]string{"a.json": "A1", "sub/b.md": "B1"})
	if err := install(fsys, dst, manifest); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "A1" {
		t.Errorf("a.json = %q", got)
	}
	if got := read(t, filepath.Join(dir, "sub", "b.md")); got != "B1" {
		t.Errorf("sub/b.md = %q", got)
	}
	var m map[string]string
	if err := json.Unmarshal([]byte(read(t, manifest.String())), &m); err != nil {
		t.Fatal(err)
	}
	if len(m) != 2 || m["a.json"] == "" || m["sub/b.md"] == "" {
		t.Errorf("manifest = %v", m)
	}
}

func TestInstallKeepsUserEdits(t *testing.T) {
	dst, manifest, dir := setup(t)
	if err := install(fsOf(map[string]string{"a.json": "A1", "b.json": "B1"}), dst, manifest); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "a.json"), []byte("user"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := install(fsOf(map[string]string{"a.json": "A2", "b.json": "B2"}), dst, manifest); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "user" {
		t.Errorf("利用者の編集が消えた: %q", got)
	}
	if got := read(t, filepath.Join(dir, "b.json")); got != "B2" {
		t.Errorf("b.json = %q", got)
	}
	// 編集されたファイルの manifest は前回のまま（次回も編集扱いが続く）
	if err := install(fsOf(map[string]string{"a.json": "A3", "b.json": "B3"}), dst, manifest); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "user" {
		t.Errorf("2 回目で利用者の編集が消えた: %q", got)
	}
}

func TestInstallUpdatesUntouched(t *testing.T) {
	dst, manifest, dir := setup(t)
	if err := install(fsOf(map[string]string{"a.json": "A1"}), dst, manifest); err != nil {
		t.Fatal(err)
	}
	if err := install(fsOf(map[string]string{"a.json": "A2"}), dst, manifest); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "A2" {
		t.Errorf("a.json = %q", got)
	}
	// 新しい中身を書いたあとも、触っていなければまた更新できる
	if err := install(fsOf(map[string]string{"a.json": "A3"}), dst, manifest); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "A3" {
		t.Errorf("a.json = %q", got)
	}
}

func TestInstallRecreatesDeleted(t *testing.T) {
	dst, manifest, dir := setup(t)
	fsys := fsOf(map[string]string{"a.json": "A1"})
	if err := install(fsys, dst, manifest); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "a.json")); err != nil {
		t.Fatal(err)
	}
	if err := install(fsys, dst, manifest); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "A1" {
		t.Errorf("a.json = %q", got)
	}
}

func TestHooksJSONIsValid(t *testing.T) {
	dst, manifest, dir := setup(t)
	if err := Install(dst, manifest); err != nil {
		t.Fatal(err)
	}
	var cfg struct {
		Hooks map[string][]struct {
			Matcher string `json:"matcher"`
			Hooks   []struct {
				Type    string `json:"type"`
				Command string `json:"command"`
			} `json:"hooks"`
		} `json:"hooks"`
	}
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, "hooks", "hooks.json"))), &cfg); err != nil {
		t.Fatal(err)
	}
	pre := cfg.Hooks["PreToolUse"]
	if len(pre) != 1 || len(pre[0].Hooks) != 1 {
		t.Fatalf("PreToolUse = %+v", pre)
	}
	if got := pre[0].Hooks[0]; got.Type != "command" || got.Command != `"$TSUMUGI_BIN" hook` {
		t.Errorf("hook = %+v", got)
	}
	for _, f := range []string{".claude-plugin/plugin.json", "skills/agent-rules/SKILL.md", "skills/orchestrator/SKILL.md"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("%s が無い: %v", f, err)
		}
	}
}

// TestEmbeddedHooks は同梱の hooks.json が、編集とコマンドの道具すべてで tsumugi hook を呼ぶことを確かめる。
// matcher から道具が漏れると、その道具は worktree の縛りをすり抜ける。
func TestEmbeddedHooks(t *testing.T) {
	b, err := embedded.ReadFile("files/hooks/hooks.json")
	if err != nil {
		t.Fatal(err)
	}
	var cfg struct {
		Hooks map[string][]struct {
			Matcher string `json:"matcher"`
			Hooks   []struct {
				Type    string `json:"type"`
				Command string `json:"command"`
			} `json:"hooks"`
		} `json:"hooks"`
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		t.Fatal(err)
	}
	pre := cfg.Hooks["PreToolUse"]
	if len(cfg.Hooks) != 1 || len(pre) != 1 || len(pre[0].Hooks) != 1 {
		t.Fatalf("PreToolUse に 1 つだけのはず: %s", b)
	}
	if pre[0].Matcher != "Edit|Write|MultiEdit|NotebookEdit|Bash" {
		t.Fatalf("matcher = %q", pre[0].Matcher)
	}
	if h := pre[0].Hooks[0]; h.Type != "command" || h.Command != `"$TSUMUGI_BIN" hook` {
		t.Fatalf("hook = %+v", h)
	}
}

// TestInstallsMCPConfig は同梱の .mcp.json が設置され、ws の MCP サーバーをシェル経由で `$TSUMUGI_BIN mcp` として起動することを確かめる。
// .mcp.json の中の ${...} の展開に頼らず、シェルに環境変数を展開させる形(Task 1 で確かめた形)から外れていないかを見る。
func TestInstallsMCPConfig(t *testing.T) {
	dst, manifest, dir := setup(t)
	if err := Install(dst, manifest); err != nil {
		t.Fatal(err)
	}
	var cfg struct {
		MCPServers map[string]struct {
			Command string   `json:"command"`
			Args    []string `json:"args"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, ".mcp.json"))), &cfg); err != nil {
		t.Fatal(err)
	}
	ws, ok := cfg.MCPServers["ws"]
	if len(cfg.MCPServers) != 1 || !ok {
		t.Fatalf("mcpServers = %+v", cfg.MCPServers)
	}
	if ws.Command != "/bin/sh" || len(ws.Args) != 2 || ws.Args[0] != "-c" || ws.Args[1] != `exec "$TSUMUGI_BIN" mcp` {
		t.Errorf("ws = %+v", ws)
	}
}
