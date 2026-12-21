// Package branch は git のブランチ名の値オブジェクトを定義する。
package branch

import (
	"fmt"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
)

// Name は git check-ref-format --branch を通るブランチ名。ゼロ値は「名前無し」。
type Name struct {
	value string
}

// NewName は git check-ref-format --branch と同じ規則で検証する。
func NewName(raw string) (Name, error) {
	if reason := invalidReason(raw); reason != "" {
		return Name{}, fmt.Errorf("%w: ブランチ名 %q は使えません（%s）", domain.ErrValidation, raw, reason)
	}
	return Name{value: raw}, nil
}

func invalidReason(s string) string {
	switch {
	case s == "":
		return "空です"
	case s == "@":
		return "「@」だけです"
	case strings.HasPrefix(s, "-"):
		return "「-」で始まっています"
	case strings.HasPrefix(s, "/"), strings.HasSuffix(s, "/"):
		return "「/」で始まるか終わっています"
	case strings.Contains(s, "//"):
		return "「//」を含んでいます"
	case strings.Contains(s, ".."):
		return "「..」を含んでいます"
	case strings.Contains(s, "@{"):
		return "「@{」を含んでいます"
	case strings.HasSuffix(s, "."):
		return "「.」で終わっています"
	}
	for _, part := range strings.Split(s, "/") {
		if strings.HasPrefix(part, ".") {
			return "「/」で区切った部分が「.」で始まっています"
		}
		if strings.HasSuffix(part, ".lock") {
			return "「/」で区切った部分が「.lock」で終わっています"
		}
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(" ~^:?*[\\", r) {
			return "使えない文字（空白、~ ^ : ? * [ \\ や制御文字）を含んでいます"
		}
	}
	return ""
}

func (n Name) String() string { return n.value }

// DirName は "/" を "-" に置き換えた、ディレクトリ名に使える形を返す。
func (n Name) DirName() string { return strings.ReplaceAll(n.value, "/", "-") }

func (n Name) IsZero() bool { return n.value == "" }

// Suffixed は同じリポの 2 体目以降のための "<n>-<i>" を返す。i は 2 以上。
func (n Name) Suffixed(i int) (Name, error) {
	if i < 2 {
		return Name{}, fmt.Errorf("%w: ブランチ名の番号 %d は 2 以上にしてください", domain.ErrValidation, i)
	}
	return NewName(fmt.Sprintf("%s-%d", n.value, i))
}
