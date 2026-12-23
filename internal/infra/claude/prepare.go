package claude

import (
	"context"
	"slices"

	"github.com/kukv/tsumugi/internal/app/session"
)

const (
	// gitBashEnv は、claude に使わせる Git Bash の場所を渡す環境変数。
	gitBashEnv = "CLAUDE_CODE_GIT_BASH_PATH"
	// powerShellTool は Windows の claude の PowerShell の道具の名前。
	powerShellTool = "PowerShell"
)

// Prepare は起動とターミナルで開く前に、OS ごとの指定を足す。GuardProbe があれば(エージェントなら)、
// claude の版がフックの "onFailure": "block" に対応しているかと、フックが worktree の外への Write を拒否するかを確かめる。
// どちらかがだめなら、ガードが働かないまま動かさないよう domain.ErrConflict で断る。
func (a *Adapter) Prepare(ctx context.Context, opts session.StartOptions) (session.StartOptions, error) {
	opts, err := platformOptions(opts)
	if err != nil {
		return session.StartOptions{}, err
	}
	if opts.GuardProbe.IsZero() {
		return opts, nil
	}
	if err := requireMinVersion(ctx, a.bin()); err != nil {
		return session.StartOptions{}, err
	}
	if err := checkHook(ctx, opts, hookShell(opts)); err != nil {
		return session.StartOptions{}, err
	}
	return opts, nil
}

// windowsOptions は Windows の claude に、見つけた Git Bash を使わせ、PowerShell の道具を止める指定を足す。元の slice は書き換えない。
func windowsOptions(opts session.StartOptions, bash string) session.StartOptions {
	opts.Env = append(slices.Clone(opts.Env), gitBashEnv+"="+bash, "CLAUDE_CODE_USE_POWERSHELL_TOOL=0")
	if !slices.Contains(opts.DisallowedTools, powerShellTool) {
		opts.DisallowedTools = append(slices.Clone(opts.DisallowedTools), powerShellTool)
	}
	return opts
}
