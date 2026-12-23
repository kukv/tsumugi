package repo

import "github.com/kukv/tsumugi/internal/domain/fspath"

// Problem は見つかったリポジトリを選べない理由。
// ゼロ値の ProblemNone は「選べる」。
type Problem string

const (
	ProblemNone     Problem = ""          // 選べる
	ProblemBadName  Problem = "bad_name"  // フォルダ名がエージェント名の規則に合わない
	ProblemNoOrigin Problem = "no_origin" // origin が無い
)

// Selectable はタスクで選べるかを返す。
func (p Problem) Selectable() bool { return p == ProblemNone }

// Message は画面に添える理由。選べるときは空文字。
func (p Problem) Message() string {
	switch p {
	case ProblemBadName:
		return "フォルダ名に使えない文字があります"
	case ProblemNoOrigin:
		return "origin がありません"
	default:
		return ""
	}
}

// Candidate は置き場所の下で見つかったリポジトリ。Path は Problem が ProblemBadName のときゼロ値。
type Candidate struct {
	Dir     fspath.Abs
	Path    Path
	Problem Problem
}

// Judge は dir のリポジトリを選べるかを決める。フォルダ名を先に見て、そのあと origin を見る。
func Judge(dir fspath.Abs, hasOrigin bool) Candidate {
	p, err := FromDir(dir)
	switch {
	case err != nil:
		return Candidate{Dir: dir, Problem: ProblemBadName}
	case !hasOrigin:
		return Candidate{Dir: dir, Path: p, Problem: ProblemNoOrigin}
	default:
		return Candidate{Dir: dir, Path: p, Problem: ProblemNone}
	}
}

// Label は画面に出す見出し(repo.Label と同じ規則)。名前が不正で Path がゼロ値でも、Dir から作る。
func (c Candidate) Label(roots []fspath.Abs) string { return dirLabel(c.Dir, roots) }
