//go:build !windows

package git

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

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
