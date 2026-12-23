package claude

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
)

// fakeVersionEnv は、テストの実行ファイルを `--version` で起動したときに書く版の出力。空なら何もしない。
const fakeVersionEnv = "TSUMUGI_FAKE_VERSION"

// runFakeVersion は引数が --version で fakeVersionEnv が付いていれば、その値を書いて終わる。
func runFakeVersion() {
	v := os.Getenv(fakeVersionEnv)
	if len(os.Args) < 2 || os.Args[1] != "--version" || v == "" {
		return
	}
	fmt.Println(v)
	os.Exit(0)
}

func TestWindowsOptions(t *testing.T) {
	orig := session.StartOptions{Env: []string{"A=1"}, DisallowedTools: []string{"Edit"}}
	bash := `C:\Program Files\Git\bin\bash.exe`

	got := windowsOptions(orig, bash)
	wantEnv := []string{"A=1", "CLAUDE_CODE_GIT_BASH_PATH=" + bash, "CLAUDE_CODE_USE_POWERSHELL_TOOL=0"}
	if !slices.Equal(got.Env, wantEnv) {
		t.Errorf("env = %v, want %v", got.Env, wantEnv)
	}
	if want := []string{"Edit", "PowerShell"}; !slices.Equal(got.DisallowedTools, want) {
		t.Errorf("disallowed = %v, want %v", got.DisallowedTools, want)
	}
	if again := windowsOptions(got, bash); !slices.Equal(again.DisallowedTools, []string{"Edit", "PowerShell"}) {
		t.Errorf("2 回目の disallowed = %v (PowerShell を重ねない)", again.DisallowedTools)
	}
	if !slices.Equal(orig.Env, []string{"A=1"}) || !slices.Equal(orig.DisallowedTools, []string{"Edit"}) {
		t.Errorf("元の指定が変わった: %+v", orig)
	}
}

// versionAdapter は、テストの実行ファイルを `claude --version` が out を書く偽の claude にした Adapter。
func versionAdapter(t *testing.T, out string) *Adapter {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(fakeVersionEnv, out)
	return &Adapter{Bin: exe}
}

func TestPrepareRefusesOldClaude(t *testing.T) {
	tests := []struct {
		name  string
		bin   func(t *testing.T) *Adapter
		shown string
	}{
		{"古い版", func(t *testing.T) *Adapter { return versionAdapter(t, "2.1.294 (Claude Code)") }, "2.1.294"},
		{"読めない版", func(t *testing.T) *Adapter { return versionAdapter(t, "garbage") }, "分かりません"},
		{"claude が無い", func(t *testing.T) *Adapter {
			return &Adapter{Bin: filepath.Join(t.TempDir(), "claude-missing")}
		}, "分かりません"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newHookEnv(t)
			_, err := tt.bin(t).Prepare(t.Context(), h.opts)
			if !errors.Is(err, domain.ErrConflict) {
				t.Fatalf("err = %v, want ErrConflict", err)
			}
			want := "Claude Code の版が古いため、エージェントを起動しません(2.1.295 以降が要ります。今は " + tt.shown + ")。claude update で更新してください。"
			if msg := strings.TrimPrefix(err.Error(), domain.ErrConflict.Error()+": "); msg != want {
				t.Fatalf("message = %q, want %q", msg, want)
			}
		})
	}
}

func TestPrepareChecksHookOnNewClaude(t *testing.T) {
	for _, v := range []string{"2.1.295 (Claude Code)", "2.1.353 (Claude Code)", "2.10.0 (Claude Code)", "3.0.0"} {
		t.Run(v, func(t *testing.T) {
			h := newHookEnv(t)
			if _, err := versionAdapter(t, v).Prepare(t.Context(), h.opts); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestPrepareRefusesWhenHookDoesNotDeny(t *testing.T) {
	h := newHookEnv(t)
	a := versionAdapter(t, "2.1.353 (Claude Code)")
	t.Setenv(fakeHookEnv, "silent")
	_, err := a.Prepare(t.Context(), h.opts)
	wantHookRefused(t, err)
}

func TestPrepareSkipsChecksWithoutGuardProbe(t *testing.T) {
	// オーケストレーターには GuardProbe が無く、版もフックも確かめない(claude が無くても通る)
	a := &Adapter{Bin: filepath.Join(t.TempDir(), "claude-missing")}
	if _, err := a.Prepare(t.Context(), session.StartOptions{Env: []string{"WS_ROLE=orchestrator"}}); err != nil {
		t.Fatal(err)
	}
}

func TestRequireMinVersionCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	a := versionAdapter(t, "2.1.353 (Claude Code)")
	if err := requireMinVersion(ctx, a.Bin); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
}
