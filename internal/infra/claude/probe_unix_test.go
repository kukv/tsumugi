//go:build !windows

package claude

import (
	"context"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

func TestProbeArgs(t *testing.T) {
	plugin, err := fspath.NewAbs("/app/claude-plugin")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--settings", `{"disableAllHooks":true}`, "--strict-mcp-config", "--no-session-persistence",
		"--plugin-dir", "/app/claude-plugin",
	}
	if got := ProbeArgs(plugin); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func probeDirs(t *testing.T) (cwd, plugin fspath.Abs) {
	t.Helper()
	cwd = startOpts(t).Cwd
	plugin, err := fspath.NewAbs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return cwd, plugin
}

func TestProbeCommands(t *testing.T) {
	resp, err := filepath.Abs(filepath.Join("testdata", "initialize.json"))
	if err != nil {
		t.Fatal(err)
	}
	want := strings.TrimSuffix(string(EncodeInitialize()), "\n")
	// 引数と環境変数が正しいときだけ返事を書き、stdin が閉じるまで待つ(本物と同じく、閉じれば終わる)
	a := &Adapter{Bin: fakeCLI(t, `[ "$ENABLE_CLAUDEAI_MCP_SERVERS" = false ] || exit 3
case "$*" in *--no-session-persistence*) ;; *) exit 4 ;; esac
IFS= read -r line
if [ "$line" = '`+want+`' ]; then
  cat '`+resp+`'
fi
cat > /dev/null
`)}
	cwd, plugin := probeDirs(t)
	got, err := a.ProbeCommands(t.Context(), cwd, plugin)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[0].Name != "compact" || got[2].Name != "tsumugi:agent-rules" {
		t.Fatalf("got %+v", got)
	}
}

func TestProbeCommandsFailsWithoutResponse(t *testing.T) {
	a := &Adapter{Bin: fakeCLI(t, "exit 0\n")}
	cwd, plugin := probeDirs(t)
	if _, err := a.ProbeCommands(t.Context(), cwd, plugin); err == nil {
		t.Fatal("返事が無ければエラーのはず")
	}
}

func TestProbeCommandsStopsAtDeadline(t *testing.T) {
	// 返事をせずに居座る CLI
	a := &Adapter{Bin: fakeCLI(t, "cat > /dev/null\n")}
	cwd, plugin := probeDirs(t)
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := a.ProbeCommands(ctx, cwd, plugin); err == nil {
		t.Fatal("期限を過ぎたらエラーのはず")
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Fatalf("期限のあと止まるまでが長すぎる: %v", d)
	}
}
