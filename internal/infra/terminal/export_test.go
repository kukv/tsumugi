package terminal

import (
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// SetOpenTimeoutForTest は openTimeout をテストの間だけ差し替える。
func SetOpenTimeoutForTest(t *testing.T, d time.Duration) {
	t.Helper()
	old := openTimeout
	openTimeout = d
	t.Cleanup(func() { openTimeout = old })
}

// WindowsCommandLineForTest は windowsCommandLine を返す。
func WindowsCommandLineForTest(args []string) string { return windowsCommandLine(args) }

// QuoteScriptForTest は、この OS で設定のコマンドの {script} に入れる形を返す。
func QuoteScriptForTest(p fspath.Abs) string { return quoteScript(p) }

// RenderForTest は、この OS で書くスクリプトの中身を返す。
func RenderForTest(dir fspath.Abs, env, argv []string) []byte { return render(dir, env, argv) }
