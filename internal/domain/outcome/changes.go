// Package outcome はエージェントの成果(差分、PR、CI)のまとめと判定を定義する。
package outcome

// Changes はエージェントのブランチの変更の量。
type Changes struct {
	Files, Added, Deleted int // origin/<Base>... からのコミット済みの差分
	Commits               int // origin/<Base> より進んだコミットの数
	Uncommitted           int // 未コミットのファイルの数
}

// CanOpenPullRequest は PR を作れるだけのコミットがあるかを返す。
func (c Changes) CanOpenPullRequest() bool { return c.Commits > 0 }
