package task

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/kukv/tsumugi/internal/domain"
)

// titleMaxLen は表示名の長さの上限(文字数)。
const titleMaxLen = 100

// Title はタスクの表示名(ブランチ名とは別)。ゼロ値は「付けていない」。
type Title struct{ value string }

// NewTitle は前後の空白を落として表示名にする。空白だけならゼロ値。
func NewTitle(raw string) (Title, error) {
	v := strings.TrimSpace(raw)
	if strings.ContainsFunc(v, unicode.IsControl) {
		return Title{}, fmt.Errorf("%w: タスクの名前に改行などの制御文字は使えません", domain.ErrValidation)
	}
	if utf8.RuneCountInString(v) > titleMaxLen {
		return Title{}, fmt.Errorf("%w: タスクの名前は %d 文字までです", domain.ErrValidation, titleMaxLen)
	}
	return Title{value: v}, nil
}

func (t Title) IsZero() bool   { return t.value == "" }
func (t Title) String() string { return t.value }
