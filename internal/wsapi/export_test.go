package wsapi

import (
	"testing"
	"time"
)

// SetReadTimeoutForTest は readTimeout をテストの間だけ差し替える。
func SetReadTimeoutForTest(t *testing.T, d time.Duration) {
	t.Helper()
	old := readTimeout
	readTimeout = d
	t.Cleanup(func() { readTimeout = old })
}
