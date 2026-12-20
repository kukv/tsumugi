// Package workspace はワークスペースの値と集約を定義する。
package workspace

import (
	"fmt"
	"slices"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

// Name はワークスペース名。ディレクトリ名になるので "/" や先頭の "." は使えない。
type Name struct {
	value string
}

func NewName(raw string) (Name, error) {
	if raw == "" || strings.Contains(raw, "/") || strings.HasPrefix(raw, ".") {
		return Name{}, fmt.Errorf("%w: invalid workspace name %q", domain.ErrValidation, raw)
	}
	return Name{value: raw}, nil
}

func (n Name) String() string { return n.value }

// Workspace はタスクを置くディレクトリと、そこで扱うリポジトリの集まり。
type Workspace struct {
	Name  Name
	Dir   fspath.Abs
	Repos []repo.Path
}

// Open は Repos の重複を除き、文字列順に並べたワークスペースを返す。
func Open(name Name, dir fspath.Abs, repos []repo.Path) Workspace {
	sorted := slices.Clone(repos)
	slices.SortFunc(sorted, func(a, b repo.Path) int { return strings.Compare(a.String(), b.String()) })
	sorted = slices.CompactFunc(sorted, func(a, b repo.Path) bool { return a == b })
	return Workspace{Name: name, Dir: dir, Repos: sorted}
}
