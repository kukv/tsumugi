package claude

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
)

// TestedVersion は動作を確認した Claude Code の版。
const TestedVersion = "2.1.353"

// ParseVersion は `claude --version` の出力(例: "2.1.353 (Claude Code)")から版の部分を取り出す。
func ParseVersion(out string) string {
	f := strings.Fields(out)
	if len(f) == 0 {
		return ""
	}
	return f[0]
}

// CheckVersion は bin の版を調べる。TestedVersion と違うときは warning を返す(起動は止めない)。
func CheckVersion(ctx context.Context, bin string) (got string, warning string, err error) {
	out, err := exec.CommandContext(ctx, bin, "--version").Output()
	if err != nil {
		return "", "", fmt.Errorf("%s --version: %w", bin, err)
	}
	got = ParseVersion(string(out))
	if got == "" {
		warning = fmt.Sprintf("Claude Code の版を読み取れませんでした。動作を確認したのは %s です。", TestedVersion)
	} else if got != TestedVersion {
		warning = fmt.Sprintf("動作を確認した Claude Code は %s です（いまは %s）。動きが違うかもしれません。", TestedVersion, got)
	}
	return got, warning, nil
}
