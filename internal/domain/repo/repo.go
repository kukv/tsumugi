// Package repo は本体の絶対パスで表すリポジトリの値オブジェクトを定義する。
package repo

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// Path はリポジトリの本体の絶対パス。ゼロ値は「リポジトリ無し」。
type Path struct {
	dir fspath.Abs
}

// NewPath は絶対パスで、フォルダ名が [A-Za-z0-9._-]+ であることを確かめる。
// フォルダ名は worktree のディレクトリ名とエージェント名になるので、エージェント名と同じ規則にする。
func NewPath(raw string) (Path, error) {
	dir, err := fspath.NewAbs(raw)
	if err != nil {
		return Path{}, fmt.Errorf("%w: リポジトリは絶対パスで指定してください: %q", domain.ErrValidation, raw)
	}
	return FromDir(dir)
}

// FromDir は dir をリポジトリの本体とみなす。規則は NewPath と同じ。
func FromDir(dir fspath.Abs) (Path, error) {
	if dir.IsZero() || !validName(filepath.Base(dir.String())) {
		return Path{}, fmt.Errorf("%w: リポジトリのフォルダ名に使えない文字があります: %q", domain.ErrValidation, dir.String())
	}
	return Path{dir: dir}, nil
}

func validName(s string) bool {
	if s == "" || s == "." || s == ".." {
		return false
	}
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
		default:
			return false
		}
	}
	return true
}

// Dir は本体のディレクトリ。
func (p Path) Dir() fspath.Abs { return p.dir }

// String は本体の絶対パス。
func (p Path) String() string { return p.dir.String() }

// Name はフォルダ名(worktree のディレクトリ名とエージェント名になる)。
func (p Path) Name() string { return filepath.Base(p.dir.String()) }

// Parent は親フォルダ名。名前がぶつかったときの付け直しに使う。
func (p Path) Parent() string { return filepath.Base(filepath.Dir(p.dir.String())) }

// Equal は同じリポジトリかを返す。
// macOS の APFS と Windows の NTFS は大文字と小文字を区別しないので、区別せずに比べる。
func (p Path) Equal(o Path) bool { return strings.EqualFold(p.dir.String(), o.dir.String()) }

func (p Path) IsZero() bool { return p.dir.IsZero() }

// Label は画面に出す見出し。p を含む最初の置き場所のフォルダ名 + 相対パス(区切りは OS の区切り文字)を返す。
// どの置き場所にも入らなければ絶対パスそのものを返す。
func Label(p Path, roots []fspath.Abs) string { return dirLabel(p.dir, roots) }

// dirLabel は dir の見出し(Label と同じ規則)を返す。
func dirLabel(dir fspath.Abs, roots []fspath.Abs) string {
	for _, root := range roots {
		rel, err := filepath.Rel(root.String(), dir.String())
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}
		return filepath.Join(filepath.Base(root.String()), rel)
	}
	return dir.String()
}
