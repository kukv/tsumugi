package claude

import (
	"os"
	"testing"
)

// TestMain は、テストの実行ファイル自身を偽の claude として起動したときに、テストの代わりにその役を務める。
func TestMain(m *testing.M) {
	runFakeClaude()
	os.Exit(m.Run())
}
