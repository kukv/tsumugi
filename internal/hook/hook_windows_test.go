package hook

import (
	"os"
	"os/exec"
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

func TestResolveRealPathRootRelativeLink(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	// \ を指すリンクは、リンクのある場所ではなく、今のドライブの根を指す
	if err := os.Symlink(`\`, filepath.Join(root, "rootlink")); err != nil {
		t.Skipf("シンボリックリンクを作れない: %v", err)
	}
	got := resolveRealPath(filepath.Join(root, "rootlink", "Windows", "x"))
	if want := filepath.VolumeName(root) + `\Windows\x`; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestResolveRealPathJunction(t *testing.T) {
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
	junction := filepath.Join(wt, "junction")
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", junction, far).CombinedOutput(); err != nil {
		t.Skipf("ジャンクションを作れない: %v\n%s", err, out)
	}
	if got, want := resolveRealPath(filepath.Join(junction, "x")), filepath.Join(far, "x"); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}

	t.Run("ジャンクション越しの外への Write は拒否", func(t *testing.T) {
		in := `{"tool_name":"Write","tool_input":{"file_path":"` + strings.ReplaceAll(filepath.Join(junction, "x"), `\`, `\\`) + `"},"cwd":"` + strings.ReplaceAll(wt, `\`, `\\`) + `"}`
		got := run(t, in, map[string]string{"WS_ROLE": "agent", "WS_WORKTREE": wt})
		if !strings.Contains(got, `"permissionDecision":"deny"`) {
			t.Fatalf("got %q", got)
		}
	})
}
