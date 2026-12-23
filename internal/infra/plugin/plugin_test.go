package plugin

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"testing/fstest"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// testBin は置き換えを確かめないテストで渡す、実行ファイルのパス。
const testBin = "/Applications/tsumugi.app/Contents/MacOS/tsumugi"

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
	if err := install(fsys, dst, manifest, testBin); err != nil {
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
	if err := install(fsOf(map[string]string{"a.json": "A1", "b.json": "B1"}), dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "a.json"), []byte("user"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := install(fsOf(map[string]string{"a.json": "A2", "b.json": "B2"}), dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "user" {
		t.Errorf("利用者の編集が消えた: %q", got)
	}
	if got := read(t, filepath.Join(dir, "b.json")); got != "B2" {
		t.Errorf("b.json = %q", got)
	}
	// 編集されたファイルの manifest は前回のまま（次回も編集扱いが続く）
	if err := install(fsOf(map[string]string{"a.json": "A3", "b.json": "B3"}), dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "user" {
		t.Errorf("2 回目で利用者の編集が消えた: %q", got)
	}
}

func TestInstallUpdatesUntouched(t *testing.T) {
	dst, manifest, dir := setup(t)
	if err := install(fsOf(map[string]string{"a.json": "A1"}), dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if err := install(fsOf(map[string]string{"a.json": "A2"}), dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "A2" {
		t.Errorf("a.json = %q", got)
	}
	// 新しい中身を書いたあとも、触っていなければまた更新できる
	if err := install(fsOf(map[string]string{"a.json": "A3"}), dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "A3" {
		t.Errorf("a.json = %q", got)
	}
}

func TestInstallRecreatesDeleted(t *testing.T) {
	dst, manifest, dir := setup(t)
	fsys := fsOf(map[string]string{"a.json": "A1"})
	if err := install(fsys, dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "a.json")); err != nil {
		t.Fatal(err)
	}
	if err := install(fsys, dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.json")); got != "A1" {
		t.Errorf("a.json = %q", got)
	}
}

// hookConfig は hooks.json の、確かめたい項目だけを写す。
type hookConfig struct {
	Hooks map[string][]struct {
		Matcher string `json:"matcher"`
		Hooks   []struct {
			Type      string   `json:"type"`
			Command   string   `json:"command"`
			Args      []string `json:"args"`
			OnFailure string   `json:"onFailure"`
		} `json:"hooks"`
	} `json:"hooks"`
}

// mcpConfig は .mcp.json の、確かめたい項目だけを写す。
type mcpConfig struct {
	MCPServers map[string]struct {
		Command string   `json:"command"`
		Args    []string `json:"args"`
	} `json:"mcpServers"`
}

// checkInstalled は書き出した hooks.json と .mcp.json が、selfBin を exec の形で起動することを確かめる。
// フックは起動に失敗したら道具を止める(onFailure: block)。
// matcher から道具が漏れると、その道具は worktree の縛りをすり抜ける。
func checkInstalled(t *testing.T, dir, selfBin string) {
	t.Helper()
	var hooks hookConfig
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, "hooks", "hooks.json"))), &hooks); err != nil {
		t.Fatalf("hooks.json が JSON として読めない: %v", err)
	}
	pre := hooks.Hooks["PreToolUse"]
	if len(hooks.Hooks) != 1 || len(pre) != 1 || len(pre[0].Hooks) != 1 {
		t.Fatalf("PreToolUse に 1 つだけのはず: %+v", hooks)
	}
	if pre[0].Matcher != "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell" {
		t.Errorf("matcher = %q", pre[0].Matcher)
	}
	h := pre[0].Hooks[0]
	if h.Type != "command" || h.Command != selfBin || !slices.Equal(h.Args, []string{"hook"}) || h.OnFailure != "block" {
		t.Errorf("hook = %+v", h)
	}

	var mcp mcpConfig
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, ".mcp.json"))), &mcp); err != nil {
		t.Fatalf(".mcp.json が JSON として読めない: %v", err)
	}
	ws, ok := mcp.MCPServers["ws"]
	if len(mcp.MCPServers) != 1 || !ok {
		t.Fatalf("mcpServers = %+v", mcp.MCPServers)
	}
	if ws.Command != selfBin || !slices.Equal(ws.Args, []string{"mcp"}) {
		t.Errorf("ws = %+v", ws)
	}
}

func TestHooksJSONIsValid(t *testing.T) {
	dst, manifest, dir := setup(t)
	if err := Install(dst, manifest, testBin); err != nil {
		t.Fatal(err)
	}
	checkInstalled(t, dir, testBin)
	for _, f := range []string{".claude-plugin/plugin.json", "skills/agent-rules/SKILL.md", "skills/orchestrator/SKILL.md"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("%s が無い: %v", f, err)
		}
	}
}

// TestInstallEmbedsSelfBin は、実行ファイルのパスに空白と日本語と \ が入っても、
// hooks.json と .mcp.json が正しい JSON になり、そのパスをそのまま起動することを確かめる。
func TestInstallEmbedsSelfBin(t *testing.T) {
	dst, manifest, dir := setup(t)
	selfBin := `C:\Users\山田 太郎\scoop\apps\tsumugi\current\tsumugi.exe`
	if err := Install(dst, manifest, selfBin); err != nil {
		t.Fatal(err)
	}
	checkInstalled(t, dir, selfBin)
}

// TestInstallRewritesWhenSelfBinChanges は、実行ファイルの場所が変わったら、利用者の編集とみなさずに書き直すことを確かめる。
func TestInstallRewritesWhenSelfBinChanges(t *testing.T) {
	dst, manifest, dir := setup(t)
	if err := Install(dst, manifest, "/Applications/A/tsumugi"); err != nil {
		t.Fatal(err)
	}
	if err := Install(dst, manifest, "/Applications/B/tsumugi"); err != nil {
		t.Fatal(err)
	}
	checkInstalled(t, dir, "/Applications/B/tsumugi")
}

// TestInstallReplacesOnlyJSON は、置き換えが名前が .json で終わるファイルだけに効くことを確かめる。
func TestInstallReplacesOnlyJSON(t *testing.T) {
	dst, manifest, dir := setup(t)
	fsys := fsOf(map[string]string{"a.json": `"{{TSUMUGI_BIN}}"`, "b.md": "{{TSUMUGI_BIN}}"})
	if err := install(fsys, dst, manifest, `C:\x "y"`); err != nil {
		t.Fatal(err)
	}
	var got string
	if err := json.Unmarshal([]byte(read(t, filepath.Join(dir, "a.json"))), &got); err != nil || got != `C:\x "y"` {
		t.Errorf("a.json = %q (%v)", got, err)
	}
	if got := read(t, filepath.Join(dir, "b.md")); got != "{{TSUMUGI_BIN}}" {
		t.Errorf("b.md = %q", got)
	}
}
