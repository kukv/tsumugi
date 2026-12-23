package terminal_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/infra/terminal"
)

// fakeOutEnv が設定されていれば、このテストの実行ファイルは偽の claude として動き、
// 受け取った引数・環境変数・cwd を JSON でそのファイルに書いて終わる。
const fakeOutEnv = "TSUMUGI_TERMINAL_FAKE_CLAUDE_OUT"

type fakeRun struct {
	Args []string `json:"args"`
	Env  []string `json:"env"`
	Cwd  string   `json:"cwd"`
}

func TestMain(m *testing.M) {
	if out := os.Getenv(fakeOutEnv); out != "" {
		wd, _ := os.Getwd()
		b, _ := json.Marshal(fakeRun{Args: os.Args[1:], Env: os.Environ(), Cwd: wd})
		if err := os.WriteFile(out, b, 0o600); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// fakeClaude はこのテストの実行ファイルのパス(偽の claude)と、それが書く JSON の読み手を返す。
// 環境変数は cmd.exe → powershell → claude と受け継がれる。
func fakeClaude(t *testing.T) (string, func(t *testing.T) fakeRun) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "fake.json")
	t.Setenv(fakeOutEnv, out)
	return self, func(t *testing.T) fakeRun {
		t.Helper()
		b, err := os.ReadFile(out)
		if err != nil {
			t.Fatalf("偽の claude が動いていない: %v", err)
		}
		var r fakeRun
		if err := json.Unmarshal(b, &r); err != nil {
			t.Fatal(err)
		}
		return r
	}
}

func envValue(env []string, key string) (string, bool) {
	for _, kv := range env {
		if k, v, ok := strings.Cut(kv, "="); ok && strings.EqualFold(k, key) {
			return v, true
		}
	}
	return "", false
}

func samePath(a, b string) bool { return strings.EqualFold(filepath.Clean(a), filepath.Clean(b)) }

const powershellCommand = "powershell -NoProfile -ExecutionPolicy Bypass -File {script}"

func TestPowerShellScriptRoundTrip(t *testing.T) {
	self, read := fakeClaude(t)
	dir := filepath.Join(t.TempDir(), "a b's 日本")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	args := []string{"it's", "$HOME", `say "hi"`, "a\nb", "", "日本語", `a\`, `--disallowedTools`, "PowerShell"}
	const x = `it's $HOME "q"` + "\n二行目 `$(date)` ‘’"
	env := []string{"X=" + x, "CLAUDE_CODE_USE_POWERSHELL_TOOL=0"}
	path := filepath.Join(t.TempDir(), "run.ps1")
	content := terminal.RenderForTest(abs(t, dir), env, append([]string{self}, args...))
	if !strings.HasPrefix(string(content), "\uFEFF") {
		t.Error("書く .ps1 に UTF-8 の BOM が無い")
	}
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}

	out, err := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path).CombinedOutput()
	if err != nil {
		t.Fatalf("powershell: %v: %s", err, out)
	}
	got := read(t)
	if !slices.Equal(got.Args, args) {
		t.Errorf("引数 = %q, want %q", got.Args, args)
	}
	if v, ok := envValue(got.Env, "X"); !ok || v != x {
		t.Errorf("X = %q (%v), want %q", v, ok, x)
	}
	if v, _ := envValue(got.Env, "CLAUDE_CODE_USE_POWERSHELL_TOOL"); v != "0" {
		t.Errorf("CLAUDE_CODE_USE_POWERSHELL_TOOL = %q", v)
	}
	if !samePath(got.Cwd, dir) {
		t.Errorf("cwd = %q, want %q", got.Cwd, dir)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("実行後もスクリプトが残っている: err = %v", err)
	}
}

func TestCommandTerminalRunsCommand(t *testing.T) {
	self, read := fakeClaude(t)
	testRunsCommand(t, func(string) string { return powershellCommand }, []string{self, "--resume", "abc"}, func(t *testing.T, o opened) {
		got := read(t)
		if !slices.Equal(got.Args, o.argv[1:]) {
			t.Errorf("引数 = %q, want %q", got.Args, o.argv[1:])
		}
		if v, _ := envValue(got.Env, "K"); v != "v" {
			t.Errorf("K = %q, want v", v)
		}
		if !samePath(got.Cwd, o.dir.String()) {
			t.Errorf("cwd = %q, want %q", got.Cwd, o.dir)
		}
		// スクリプトは最初に自分を消す
		if entries, _ := os.ReadDir(o.scriptDir); len(entries) != 0 {
			t.Errorf("ScriptDir の中身 = %v", entries)
		}
	})
}

func TestCommandTerminalReportsFailure(t *testing.T) {
	testReportsFailure(t, "echo bad 1>&2 & echo {script} >nul & exit 3")
}

func TestCommandTerminalTimesOut(t *testing.T) {
	testTimesOut(t, "ping -n 30 127.0.0.1 >nul & echo {script} >nul")
}

func TestCommandTerminalRemovesScriptOnFailure(t *testing.T) {
	testRemovesScriptOnFailure(t, "echo {script} >nul & cmd /c exit 3")
}

func TestDefaultCommandOnWindows(t *testing.T) {
	if got := terminal.DefaultCommand().String(); got != "wt.exe powershell -NoProfile -ExecutionPolicy Bypass -File {script}" {
		t.Errorf("DefaultCommand = %q", got)
	}
}
