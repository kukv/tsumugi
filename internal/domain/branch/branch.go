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
		return Name{}, fmt.Errorf("%w: invalid branch name %q: %s", domain.ErrValidation, raw, reason)
	}
	return Name{value: raw}, nil
}

func invalidReason(s string) string {
	switch {
	case s == "":
		return "empty"
	case s == "@":
		return "'@' alone"
	case strings.HasPrefix(s, "-"):
		return "starts with '-'"
	case strings.HasPrefix(s, "/"), strings.HasSuffix(s, "/"):
		return "starts or ends with '/'"
	case strings.Contains(s, "//"):
		return "contains '//'"
	case strings.Contains(s, ".."):
		return "contains '..'"
	case strings.Contains(s, "@{"):
		return "contains '@{'"
	case strings.HasSuffix(s, "."):
		return "ends with '.'"
	}
	for _, part := range strings.Split(s, "/") {
		if strings.HasPrefix(part, ".") {
			return "component starts with '.'"
		}
		if strings.HasSuffix(part, ".lock") {
			return "component ends with '.lock'"
		}
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(" ~^:?*[\\", r) {
			return "contains a forbidden character"
		}
	}
	return ""
}

func (n Name) String() string { return n.value }

// DirName は "/" を "-" に置き換えた、ディレクトリ名に使える形を返す。
func (n Name) DirName() string { return strings.ReplaceAll(n.value, "/", "-") }

func (n Name) IsZero() bool { return n.value == "" }
