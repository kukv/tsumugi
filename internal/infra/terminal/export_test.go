package terminal

import (
	"testing"
	"time"
)

// SetOpenTimeoutForTest は openTimeout をテストの間だけ差し替える。
func SetOpenTimeoutForTest(t *testing.T, d time.Duration) {
	t.Helper()
	old := openTimeout
	openTimeout = d
	t.Cleanup(func() { openTimeout = old })
}
