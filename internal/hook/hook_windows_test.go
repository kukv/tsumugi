package hook

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveRealPathWithVolume(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	far := filepath.Join(root, "far")
	wt := filepath.Join(root, "wt")
	for _, dir := range []string{far, wt} {
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(far, filepath.Join(wt, "link")); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}
	want := filepath.Join(far, "x")
	backslash := wt + `\link\x`
	for _, p := range []string{backslash, strings.ReplaceAll(backslash, `\`, "/")} {
		got := resolveRealPath(p)
		if got != want {
			t.Errorf("resolveRealPath(%q) = %q, want %q", p, got, want)
		}
		if vol := filepath.VolumeName(root); vol == "" || !strings.HasPrefix(got, vol) {
			t.Errorf("ドライブ文字が残っていない: %q (volume %q)", got, vol)
		}
	}
}
