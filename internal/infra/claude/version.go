package claude

import (
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
)

// TestedVersion は動作を確認した Claude Code の版。
const TestedVersion = "2.1.353"

// minVersion はエージェントを起動できる最も古い Claude Code の版。
// これより古いとフックの "onFailure": "block" が効かず、フックが落ちたときにガードが働かないまま動く。
const minVersion = "2.1.295"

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

// requireMinVersion は bin の版が minVersion 以上かを確かめる。古いか読めなければ domain.ErrConflict。
// ctx が取り消されていれば ctx.Err() を返す(版が古いとは言わない)。
func requireMinVersion(ctx context.Context, bin string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	runCtx, cancel := context.WithTimeout(ctx, hookCheckTimeout)
	defer cancel()
	got := ""
	if out, err := exec.CommandContext(runCtx, bin, "--version").Output(); err == nil { //nolint:gosec // 起動するのは設定された claude
		got = ParseVersion(string(out))
	}
	// 待ちきれなかった(claude が答えない)のは版が読めないものとして断り、呼び出し元の取り消しだけをそのまま返す
	if err := ctx.Err(); err != nil {
		return err
	}
	if atLeast(got, minVersion) {
		return nil
	}
	if _, ok := versionParts(got); !ok {
		got = "分かりません"
	}
	return fmt.Errorf("%w: Claude Code の版が古いため、エージェントを起動しません(%s 以降が要ります。今は %s)。claude update で更新してください。", domain.ErrConflict, minVersion, got)
}

// atLeast は v が min 以上の版か。どちらかが数字を . でつないだ形でなければ偽。
func atLeast(v, minimum string) bool {
	a, ok := versionParts(v)
	if !ok {
		return false
	}
	b, ok := versionParts(minimum)
	if !ok {
		return false
	}
	for i := range max(len(a), len(b)) {
		x, y := part(a, i), part(b, i)
		if x != y {
			return x > y
		}
	}
	return true
}

func part(p []int, i int) int {
	if i < len(p) {
		return p[i]
	}
	return 0
}

// versionParts は "2.1.353" を [2 1 353] にする。数字を . でつないだ形でなければ偽。
func versionParts(v string) ([]int, bool) {
	if v == "" {
		return nil, false
	}
	fs := strings.Split(v, ".")
	out := make([]int, len(fs))
	for i, f := range fs {
		n, err := strconv.Atoi(f)
		if err != nil || n < 0 {
			return nil, false
		}
		out[i] = n
	}
	return out, true
}
