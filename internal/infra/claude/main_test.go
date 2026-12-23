package claude

import (
	"os"
	"testing"
)

// TestMain は、テストの実行ファイル自身を偽の claude や偽のフックとして起動したときに、テストの代わりにその役を務める。
func TestMain(m *testing.M) {
	runFakeClaude()
	runFakeHook()
	runFakeVersion()
	os.Exit(m.Run())
}
