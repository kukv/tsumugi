package repo_test

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func mustAbs(t *testing.T, raw string) fspath.Abs {
	t.Helper()
	return fspathtest.Abs(t, raw)
}

func mustPath(t *testing.T, raw string) repo.Path {
	t.Helper()
	p, err := repo.NewPath(fspathtest.Path(raw))
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestNewPath(t *testing.T) {
	p := mustPath(t, "/src/x/../api")
	if p.Name() != "api" || p.Parent() != "src" || p.String() != fspathtest.Path("/src/api") || p.Dir().String() != fspathtest.Path("/src/api") {
		t.Fatalf("got %q name=%q parent=%q", p, p.Name(), p.Parent())
	}
	for _, raw := range []string{"src/api", fspathtest.Path("/src/my app"), fspathtest.Path("/src/日本語"), ""} {
		if _, err := repo.NewPath(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("NewPath(%q): err = %v, want ErrValidation", raw, err)
		}
	}
	q, err := repo.FromDir(mustAbs(t, "/src/api"))
	if err != nil || !q.Equal(p) {
		t.Errorf("FromDir = %q, %v", q, err)
	}
}

func TestPathEqualIgnoresCase(t *testing.T) {
	if !mustPath(t, "/Src/API").Equal(mustPath(t, "/src/api")) {
		t.Error("/Src/API と /src/api が Equal でない")
	}
	if mustPath(t, "/src/api").Equal(mustPath(t, "/src/web")) {
		t.Error("/src/api と /src/web が Equal")
	}
}

func TestLabel(t *testing.T) {
	roots := []fspath.Abs{mustAbs(t, "/home/me/src"), mustAbs(t, "/home/me/ghq")}
	sep := string(filepath.Separator)
	tests := map[string]string{
		"/home/me/ghq/github.com/kukv/tsumugi": "ghq" + sep + "github.com" + sep + "kukv" + sep + "tsumugi",
		"/home/me/src/api":                     "src" + sep + "api",
		"/opt/x":                               fspathtest.Path("/opt/x"),
		"/home/me/src2/a":                      fspathtest.Path("/home/me/src2/a"), // 前方一致だけで src に入れない
	}
	for raw, want := range tests {
		if got := repo.Label(mustPath(t, raw), roots); got != want {
			t.Errorf("Label(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestJudge(t *testing.T) {
	ok := repo.Judge(mustAbs(t, "/src/api"), true)
	if ok.Problem != repo.ProblemNone || !ok.Problem.Selectable() || ok.Path.String() != fspathtest.Path("/src/api") || ok.Dir.String() != fspathtest.Path("/src/api") {
		t.Errorf("origin あり = %+v", ok)
	}
	noOrigin := repo.Judge(mustAbs(t, "/src/api"), false)
	if noOrigin.Problem != repo.ProblemNoOrigin || noOrigin.Problem.Selectable() || noOrigin.Path.String() != fspathtest.Path("/src/api") {
		t.Errorf("origin なし = %+v", noOrigin)
	}
	bad := repo.Judge(mustAbs(t, "/src/my app"), true)
	if bad.Problem != repo.ProblemBadName || bad.Problem.Selectable() || !bad.Path.IsZero() || bad.Dir.String() != fspathtest.Path("/src/my app") {
		t.Errorf("使えない名前 = %+v", bad)
	}
	if got := repo.ProblemBadName.Message(); got != "フォルダ名に使えない文字があります" {
		t.Errorf("ProblemBadName.Message() = %q", got)
	}
	if got := repo.ProblemNoOrigin.Message(); got != "origin がありません" {
		t.Errorf("ProblemNoOrigin.Message() = %q", got)
	}
}

// 名前が不正でパスを作れない候補も、フォルダから見出しを作る
func TestCandidateLabel(t *testing.T) {
	roots := []fspath.Abs{mustAbs(t, "/home/me/src")}
	c := repo.Judge(mustAbs(t, "/home/me/src/bad name"), true)
	if want := "src" + string(filepath.Separator) + "bad name"; c.Label(roots) != want {
		t.Errorf("Label = %q, want %q", c.Label(roots), want)
	}
}
