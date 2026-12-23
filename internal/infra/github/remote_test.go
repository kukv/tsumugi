package github

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// repoWithOrigin は origin を url にした本体を作る。url が空なら origin を足さない。
func repoWithOrigin(t *testing.T, url string) fspath.Abs {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git がない")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	dir := t.TempDir()
	git := func(args ...string) {
		if out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q")
	if url != "" {
		git("remote", "add", "origin", url)
	}
	d, err := fspath.NewAbs(dir)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

// ghAnswers は gh の代わりに err を返し、渡った引数を args に残す。
func ghAnswers(err error, args *[]string) *GitHub {
	return &GitHub{run: func(_ context.Context, a ...string) (string, error) {
		*args = a
		return "", err
	}}
}

// ghFailed は本物の run が gh の失敗を包むのと同じ形のエラー。
func ghFailed(reason string) error {
	return fmt.Errorf("%w: GitHub とやり取りできませんでした: %s", domain.ErrConflict, reason)
}

// github.com は、gh にログインしていなくても「GitHub ではない」にしない。
func TestRemoteGitHubComNeverNotHosted(t *testing.T) {
	for _, url := range []string{
		"https://github.com/kukv/tsumugi.git", "git@github.com:kukv/tsumugi.git", "https://GitHub.com/kukv/tsumugi",
		"ssh://git@ssh.github.com:443/kukv/tsumugi.git",
	} {
		var args []string
		r, err := ghAnswers(ghFailed("You are not logged into any GitHub hosts."), &args).
			Remote(context.Background(), repoWithOrigin(t, url))
		if err != nil || !r.IsGitHub() || !strings.HasSuffix(r.Slug(), "/kukv/tsumugi") {
			t.Errorf("Remote(%q) = %+v, %v, want github.com/kukv/tsumugi の GitHub", url, r, err)
		}
		if args != nil {
			t.Errorf("gh を呼んだ: %q", args)
		}
	}
}

func TestRemoteAsksGhForOtherHosts(t *testing.T) {
	dir := repoWithOrigin(t, "ssh://git@ghe.example.com/team/api")
	t.Run("ログインしている", func(t *testing.T) {
		var args []string
		r, err := ghAnswers(nil, &args).Remote(context.Background(), dir)
		if err != nil || !r.IsGitHub() || r.Slug() != "ghe.example.com/team/api" {
			t.Errorf("Remote = %+v, %v, want GitHub", r, err)
		}
		if want := []string{"auth", "status", "--hostname", "ghe.example.com"}; !slices.Equal(args, want) {
			t.Errorf("args = %q, want %q", args, want)
		}
	})
	t.Run("ログインしていない", func(t *testing.T) {
		var args []string
		r, err := ghAnswers(ghFailed("You are not logged in to gitlab.com"), &args).Remote(context.Background(), dir)
		if err != nil || r.IsGitHub() {
			t.Errorf("Remote = %+v, %v, want GitHub ではない", r, err)
		}
	})
	t.Run("gh が無い", func(t *testing.T) {
		var args []string
		_, err := ghAnswers(ghFailed(`exec: "gh": executable file not found in $PATH`), &args).Remote(context.Background(), dir)
		if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "executable file not found") {
			t.Errorf("err = %v, want gh の理由を残した ErrConflict", err)
		}
	})
}

func TestRemoteWithoutOrigin(t *testing.T) {
	var args []string
	_, err := ghAnswers(nil, &args).Remote(context.Background(), repoWithOrigin(t, ""))
	if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "origin がありません") {
		t.Errorf("err = %v, want 「origin がありません」の ErrConflict", err)
	}
}

// url.<base>.insteadOf で書き換えた先で判定する。
func TestRemoteFollowsInsteadOf(t *testing.T) {
	dir := repoWithOrigin(t, "gh:kukv/tsumugi.git")
	if out, err := exec.Command("git", "-C", dir.String(), "config", "url.https://github.com/.insteadOf", "gh:").CombinedOutput(); err != nil {
		t.Fatalf("git config: %v\n%s", err, out)
	}
	var args []string
	r, err := ghAnswers(nil, &args).Remote(context.Background(), dir)
	if err != nil || !r.IsGitHub() || r.Slug() != "github.com/kukv/tsumugi" {
		t.Errorf("Remote = %+v, %v, want github.com/kukv/tsumugi の GitHub", r, err)
	}
	if args != nil {
		t.Errorf("gh を呼んだ: %q", args)
	}
}

// ローカルのパスなど、形の分からない origin は GitHub ではない。gh にも聞かない。
func TestRemoteUnknownOriginIsNotGitHub(t *testing.T) {
	for _, url := range []string{"/srv/git/api.git", "../sibling"} {
		var args []string
		r, err := ghAnswers(nil, &args).Remote(context.Background(), repoWithOrigin(t, url))
		if err != nil || r.IsGitHub() {
			t.Errorf("Remote(%q) = %+v, %v, want GitHub ではない", url, r, err)
		}
		if args != nil {
			t.Errorf("gh を呼んだ: %q", args)
		}
	}
}

// リポジトリでない場所では「origin がありません」にせず、git の理由を残す。
func TestRemoteNotARepo(t *testing.T) {
	repoWithOrigin(t, "") // git が無ければ飛ばし、利用者の設定を切り離す
	dir, err := fspath.NewAbs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var args []string
	_, err = ghAnswers(nil, &args).Remote(context.Background(), dir)
	if !errors.Is(err, domain.ErrConflict) || strings.Contains(err.Error(), "origin がありません") {
		t.Errorf("err = %v, want git の理由の ErrConflict", err)
	}
}
