//go:build !windows

package claude

import "github.com/kukv/tsumugi/internal/app/session"

// platformOptions は Unix では何も足さない。
func platformOptions(opts session.StartOptions) (session.StartOptions, error) {
	return opts, nil
}

// hookShell はシェルの形のフックを動かすシェル。Claude Code と同じく sh。
func hookShell(session.StartOptions) string { return "/bin/sh" }
