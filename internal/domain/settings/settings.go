// Package settings は利用者が変えられる設定の値を定義する。
package settings

import (
	"fmt"
	"slices"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

const scriptPlaceholder = "{script}"

// TerminalCommand はターミナルで起動スクリプトを開くコマンド。"{script}" を含む。
type TerminalCommand struct {
	value string
}

// NewTerminalCommand は前後の空白を除き、空か "{script}" を含まなければ ErrValidation を返す。
func NewTerminalCommand(raw string) (TerminalCommand, error) {
	v := strings.TrimSpace(raw)
	if v == "" || !strings.Contains(v, scriptPlaceholder) {
		return TerminalCommand{}, fmt.Errorf("%w: ターミナルのコマンドには %s を入れてください: %q", domain.ErrValidation, scriptPlaceholder, raw)
	}
	return TerminalCommand{value: v}, nil
}

func DefaultTerminalCommand() TerminalCommand {
	return TerminalCommand{value: "open -a Terminal " + scriptPlaceholder}
}

func (c TerminalCommand) String() string { return c.value }

// Expand はすべての {script} を、単一引用符で囲んだパスに置き換える。
func (c TerminalCommand) Expand(script fspath.Abs) string {
	quoted := "'" + strings.ReplaceAll(script.String(), "'", `'\''`) + "'"
	return strings.ReplaceAll(c.value, scriptPlaceholder, quoted)
}

// Locations はリポジトリとワークスペースの置き場所。ゼロ値は「未設定」。
type Locations struct {
	RepoRoots     []fspath.Abs
	WorkspaceRoot fspath.Abs
}

// NewLocations はリポジトリの置き場所が 0 個か、ワークスペースの置き場所が無ければ ErrValidation を返す。
// 同じリポジトリの置き場所は、大文字と小文字を区別せずに 1 つにまとめる。
func NewLocations(repoRoots []fspath.Abs, workspaceRoot fspath.Abs) (Locations, error) {
	if len(repoRoots) == 0 {
		return Locations{}, fmt.Errorf("%w: リポジトリの置き場所を 1 つ以上指定してください", domain.ErrValidation)
	}
	if workspaceRoot.IsZero() {
		return Locations{}, fmt.Errorf("%w: ワークスペースの置き場所を指定してください", domain.ErrValidation)
	}
	roots := make([]fspath.Abs, 0, len(repoRoots))
	for _, r := range repoRoots {
		same := func(o fspath.Abs) bool { return strings.EqualFold(o.String(), r.String()) }
		if !slices.ContainsFunc(roots, same) {
			roots = append(roots, r)
		}
	}
	return Locations{RepoRoots: roots, WorkspaceRoot: workspaceRoot}, nil
}

type Settings struct {
	Terminal  TerminalCommand
	Locations Locations
}

// Ready は置き場所が決まっていて、ワークスペースとタスクを作れるかを返す。
func (s Settings) Ready() bool {
	return len(s.Locations.RepoRoots) > 0 && !s.Locations.WorkspaceRoot.IsZero()
}

func Default() Settings {
	return Settings{Terminal: DefaultTerminalCommand()}
}
