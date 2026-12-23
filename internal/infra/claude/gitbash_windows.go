package claude

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
)

var errNoGitBash = fmt.Errorf("%w: Git Bash が見つからないため、エージェントを起動しません。Git for Windows を入れるか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe の場所を設定してください。", domain.ErrConflict)

// defaultGitBash は Git for Windows の既定の入れ先の bash.exe。
var defaultGitBash = []string{`C:\Program Files\Git\bin\bash.exe`, `C:\Program Files (x86)\Git\bin\bash.exe`}

// findGitBash は Claude Code と同じ順で Git Bash を探す: 環境変数 CLAUDE_CODE_GIT_BASH_PATH(名前が bash か sh で、ファイルがあるときだけ)
// → 既定の入れ先の 2 か所 → PATH の git のある Git の bin\bash.exe(git の場所から親へ 3 段まで上る。node_modules と .venv の下の git は使わない)。
// lookPath はリンクを解いた実体の場所を返す。見つからなければ domain.ErrConflict。
func findGitBash(getenv func(string) string, lookPath func(string) (string, error), exists func(string) bool) (string, error) {
	if p := getenv(gitBashEnv); p != "" && isShellName(filepath.Base(p)) && exists(p) {
		return p, nil
	}
	for _, p := range defaultGitBash {
		if exists(p) {
			return p, nil
		}
	}
	if git, err := lookPath("git"); err == nil && !underToolDir(git) {
		dir := filepath.Dir(git)
		for range 4 { // git のあるフォルダと、その親を 3 段まで
			if p := filepath.Join(dir, "bin", "bash.exe"); exists(p) {
				return p, nil
			}
			dir = filepath.Dir(dir)
		}
	}
	return "", errNoGitBash
}

func isShellName(name string) bool {
	return slices.ContainsFunc([]string{"bash.exe", "sh.exe", "bash", "sh"}, func(n string) bool { return strings.EqualFold(n, name) })
}

// underToolDir は p が node_modules か .venv の下にあるか。そこの git は Git for Windows ではないので使わない。
func underToolDir(p string) bool {
	return slices.ContainsFunc(strings.Split(filepath.ToSlash(p), "/"), func(e string) bool {
		return strings.EqualFold(e, "node_modules") || strings.EqualFold(e, ".venv")
	})
}

// lookPathReal は PATH から name を探し、リンクを解いた実体の場所を返す(解けなければ見つけた場所のまま)。
func lookPathReal(name string) (string, error) {
	p, err := exec.LookPath(name)
	if err != nil {
		return "", err
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r, nil
	}
	return p, nil
}

func isFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}
