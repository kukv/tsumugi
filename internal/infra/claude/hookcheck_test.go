package claude

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/hook"
	"github.com/kukv/tsumugi/internal/infra/plugin"
)

// fakeHookEnv は、テストの実行ファイルを `hook` で起動したときの役。空なら本物の hook.Run を流す。
//   - silent: 何も書かずに 0 で終わる
//   - exit1: 1 で終わる
//   - sleep: 眠る
const fakeHookEnv = "TSUMUGI_FAKE_HOOK"

// runFakeHook は引数が hook なら、フックの役を務めて終わる。そうでなければ何もしない。
func runFakeHook() {
	if len(os.Args) < 2 || os.Args[1] != "hook" {
		return
	}
	switch os.Getenv(fakeHookEnv) {
	case "silent":
		os.Exit(0)
	case "exit1":
		os.Exit(1)
	case "sleep":
		time.Sleep(time.Minute)
		os.Exit(0)
	}
	os.Exit(hook.Run(os.Stdin, os.Stdout, os.Getenv))
}

// hookEnv は本物のプラグインを書き出した場所と、それを使うエージェントの指定。
type hookEnv struct {
	opts  session.StartOptions
	self  string // フックとして起動される実行ファイル(テストの実行ファイルの写し)
	hooks string // hooks.json の場所
}

// newHookEnv は、空白と日本語を含むフォルダにテストの実行ファイルを写し、それを selfBin にして本物のプラグインを書き出す。
// worktree とタスクのディレクトリは desktop.Spec と同じ環境変数で渡す。
func newHookEnv(t *testing.T) hookEnv {
	t.Helper()
	root := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	self := filepath.Join(root, "山田 太郎", "tsumugi"+filepath.Ext(exe))
	copyFile(t, exe, self)

	pluginDir := mustAbs(t, filepath.Join(root, "plugin"))
	if err := plugin.Install(pluginDir, mustAbs(t, filepath.Join(root, "plugin.sha256.json")), self); err != nil {
		t.Fatal(err)
	}
	taskDir := mustAbs(t, filepath.Join(root, "tasks", "fix-login"))
	worktree := taskDir.Join("tsumugi")
	if err := os.MkdirAll(worktree.String(), 0o750); err != nil {
		t.Fatal(err)
	}
	return hookEnv{
		opts: session.StartOptions{
			Cwd:        worktree,
			PluginDir:  pluginDir,
			GuardProbe: taskDir.Join(".tsumugi-guard-probe"),
			Env: []string{
				"WS_WORKTREE=" + worktree.String(),
				"WS_TASK_DIR=" + taskDir.String(),
				"WS_ROLE=agent",
				"TSUMUGI_BIN=" + self,
			},
		},
		self:  self,
		hooks: filepath.Join(pluginDir.String(), "hooks", "hooks.json"),
	}
}

func mustAbs(t *testing.T, p string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(p)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func copyFile(t *testing.T, src, dst string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		t.Fatal(err)
	}
	in, err := os.Open(src) //nolint:gosec // テストの実行ファイル自身
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o700) //nolint:gosec // テスト用の一時ディレクトリ
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}

func (h hookEnv) writeHooks(t *testing.T, body string) {
	t.Helper()
	if err := os.WriteFile(h.hooks, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// wantHookRefused は、err がフックを確かめられないための ErrConflict であることを確かめる。
func wantHookRefused(t *testing.T, err error) {
	t.Helper()
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want ErrConflict", err)
	}
	msg := strings.TrimPrefix(err.Error(), domain.ErrConflict.Error()+": ")
	if !strings.HasPrefix(msg, "フックが働くことを確かめられないため、エージェントを起動しません: ") {
		t.Fatalf("message = %q", msg)
	}
}

func TestCheckHookWithRealHook(t *testing.T) {
	h := newHookEnv(t)
	if err := checkHook(t.Context(), h.opts, "/bin/sh"); err != nil {
		t.Fatal(err)
	}
}

func TestCheckHookRefuses(t *testing.T) {
	tests := []struct {
		name   string
		reason string // 文の終わり(起動できないときは理由の頭)
		setup  func(t *testing.T, h hookEnv)
	}{
		{"フックが何も書かない", "フックが拒否しませんでした", func(t *testing.T, _ hookEnv) { t.Setenv(fakeHookEnv, "silent") }},
		{"フックが 1 で終わる", "フックが拒否しませんでした", func(t *testing.T, _ hookEnv) { t.Setenv(fakeHookEnv, "exit1") }},
		{"フックが終わらない", "フックが時間内に終わりませんでした", func(t *testing.T, _ hookEnv) {
			t.Setenv(fakeHookEnv, "sleep")
			prev := hookCheckTimeout
			hookCheckTimeout = 300 * time.Millisecond
			t.Cleanup(func() { hookCheckTimeout = prev })
		}},
		{"実行ファイルが無い", "フックを起動できません: ", func(t *testing.T, h hookEnv) {
			if err := os.Remove(h.self); err != nil {
				t.Fatal(err)
			}
		}},
		{"hooks.json が無い", "hooks.json を読めません", func(t *testing.T, h hookEnv) {
			if err := os.Remove(h.hooks); err != nil {
				t.Fatal(err)
			}
		}},
		{"matcher が Bash だけ", "Write に当たるフックがありません", func(t *testing.T, h hookEnv) {
			b, err := os.ReadFile(h.hooks)
			if err != nil {
				t.Fatal(err)
			}
			h.writeHooks(t, strings.Replace(string(b), `"Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell"`, `"Bash"`, 1))
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newHookEnv(t)
			tt.setup(t, h)
			err := checkHook(t.Context(), h.opts, "/bin/sh")
			wantHookRefused(t, err)
			if _, reason, _ := strings.Cut(err.Error(), "起動しません: "); !strings.HasPrefix(reason, tt.reason) {
				t.Fatalf("reason = %q, want %q", reason, tt.reason)
			}
		})
	}
}

func TestCheckHookShellForm(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("シェルの形を /bin/sh で流すのは Unix だけ")
	}
	h := newHookEnv(t)
	h.writeHooks(t, `{"hooks":{"PreToolUse":[{"matcher":"Write","hooks":[{"type":"command","command":"\"$TSUMUGI_BIN\" hook"}]}]}}`)
	if err := checkHook(t.Context(), h.opts, "/bin/sh"); err != nil {
		t.Fatal(err)
	}
}
