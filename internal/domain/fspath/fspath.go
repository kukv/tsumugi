// Package fspath は絶対パスの値オブジェクトを定義する。
package fspath

import (
	"fmt"
	"path/filepath"

	"github.com/kukv/tsumugi/internal/domain"
)

// Abs は filepath.Clean 済みの絶対パス。ゼロ値は「パス無し」。
type Abs struct {
	value string
}

// NewAbs は絶対パスでなければ ErrValidation を返す。
func NewAbs(raw string) (Abs, error) {
	if !filepath.IsAbs(raw) {
		return Abs{}, fmt.Errorf("%w: absolute path required: %q", domain.ErrValidation, raw)
	}
	return Abs{value: filepath.Clean(raw)}, nil
}

func (a Abs) String() string { return a.value }

// Join は要素を連ねた絶対パスを返す。
func (a Abs) Join(elem ...string) Abs {
	return Abs{value: filepath.Join(append([]string{a.value}, elem...)...)}
}

func (a Abs) IsZero() bool { return a.value == "" }
