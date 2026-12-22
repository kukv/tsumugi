package task

import (
	"fmt"
	"strings"
	"unicode"

	"github.com/kukv/tsumugi/internal/domain"
)

// nameMaxBytes はタスク名の長さの上限(バイト数)。DirName がファイル名の長さの上限に収まるようにする。
const nameMaxBytes = 255

// Name はタスク名。ブランチ名とは別で、日本語や空白も使える。ゼロ値は「名前無し」。
type Name struct{ value string }

// NewName は前後の空白を落としてタスク名にする。
func NewName(raw string) (Name, error) {
	v := strings.TrimSpace(raw)
	if reason := invalidNameReason(v); reason != "" {
		return Name{}, fmt.Errorf("%w: %s", domain.ErrValidation, reason)
	}
	return Name{value: v}, nil
}

func invalidNameReason(s string) string {
	switch {
	case s == "":
		return "タスク名が空です"
	case strings.ContainsFunc(s, unicode.IsControl):
		return "タスク名に改行などの制御文字は使えません"
	case strings.HasPrefix(s, "."):
		return "タスク名は「.」で始められません"
	case !strings.ContainsFunc(s, isLetterOrDigit):
		return "タスク名に文字か数字を入れてください"
	case len(s) > nameMaxBytes:
		return "タスク名が長すぎます（日本語でおよそ 80 文字まで）"
	}
	return ""
}

func isLetterOrDigit(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

func (n Name) String() string { return n.value }

// DirName はタスクのディレクトリ名を返す。文字と数字(日本語も)、"-"、"_"、"." を残し、
// それ以外の並びを "-" 1 つにして、両端の "-" と先頭の "." を落とす
// (空白や記号を含むパスで動かない道具があり、"." で始まると隠しディレクトリになるため)。
func (n Name) DirName() string {
	kept := strings.FieldsFunc(n.value, func(r rune) bool {
		return !isLetterOrDigit(r) && !unicode.IsMark(r) && !strings.ContainsRune("-_.", r)
	})
	return strings.TrimRight(strings.TrimLeft(strings.Join(kept, "-"), "-."), "-")
}
