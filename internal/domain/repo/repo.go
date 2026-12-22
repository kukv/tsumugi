// Package repo は ghq のフルパスで表すリポジトリの値オブジェクトを定義する。
package repo

import (
	"fmt"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
)

// Path は "<host>/<owner>/<name>" の形のリポジトリのパス。
type Path struct {
	host, owner, name string
}

// NewPath は 3 つの部分それぞれが [A-Za-z0-9._-]+ で、"." と ".." でないことを確かめる。
func NewPath(raw string) (Path, error) {
	parts := strings.Split(raw, "/")
	if len(parts) != 3 {
		return Path{}, fmt.Errorf("%w: リポジトリは <host>/<owner>/<name> の形で指定してください: %q", domain.ErrValidation, raw)
	}
	for _, p := range parts {
		if !validPart(p) {
			return Path{}, fmt.Errorf("%w: リポジトリのパスが正しくありません: %q", domain.ErrValidation, raw)
		}
	}
	return Path{host: parts[0], owner: parts[1], name: parts[2]}, nil
}

func validPart(s string) bool {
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

func (p Path) String() string { return p.host + "/" + p.owner + "/" + p.name }

// Name はリポジトリ名(worktree のディレクトリ名とエージェント名になる)。
func (p Path) Name() string { return p.name }

func (p Path) Owner() string { return p.owner }
