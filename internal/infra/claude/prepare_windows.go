package claude

import (
	"os"
	"strings"

	"github.com/kukv/tsumugi/internal/app/session"
)

// platformOptions は Git Bash を Claude Code と同じ順で探し、claude に渡す。見つからなければ domain.ErrConflict。
func platformOptions(opts session.StartOptions) (session.StartOptions, error) {
	bash, err := findGitBash(os.Getenv, lookPathReal, isFile)
	if err != nil {
		return session.StartOptions{}, err
	}
	return windowsOptions(opts, bash), nil
}

// hookShell はシェルの形のフックを動かすシェル。platformOptions が足した Git Bash(Claude Code と同じもの)。
func hookShell(opts session.StartOptions) string {
	for i := len(opts.Env) - 1; i >= 0; i-- {
		if v, ok := strings.CutPrefix(opts.Env[i], gitBashEnv+"="); ok {
			return v
		}
	}
	return ""
}
