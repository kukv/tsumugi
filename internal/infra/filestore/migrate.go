package filestore

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// stateVersion は今の state.json の版。2 からリポジトリを本体の絶対パスで持つ。
const stateVersion = 2

// migrate は version が 2 より小さい state.json を、元の中身を state.json.v1-backup に写してから 2 の形にして書き戻す。
// backup に失敗したら移行せずにエラーを返す(元のファイルは残す)。
func (s *Store) migrate(st stateRow, legacyGhqRoot fspath.Abs) (stateRow, error) {
	if st.Version >= stateVersion {
		return st, nil
	}
	b, err := os.ReadFile(s.statePath().String())
	if err != nil {
		return stateRow{}, fmt.Errorf("state.json の移行の前に、元の中身を読めません: %w", err)
	}
	//nolint:gosec // 書く先はアプリの状態の置き場の中の決まった名前
	if err := os.WriteFile(s.dir.Join("state.json.v1-backup").String(), b, filePerm); err != nil {
		return stateRow{}, fmt.Errorf("state.json の移行の前に、元の中身を残せません: %w", err)
	}
	next := migrateV1(st, legacyGhqRoot)
	if err := s.write(next); err != nil {
		return stateRow{}, err
	}
	return next, nil
}

// migrateV1 は version 1(リポジトリを github.com/<owner>/<name> で持つ)の状態を version 2 の形にする。
// エージェントとチェックアウトのリポジトリは repoDir で置き換える(repoDir が無い行は空のままにし、読むときに壊れた行になる)。
// ワークスペースの候補リポジトリは legacyGhqRoot + 古い値にし、legacyGhqRoot がゼロ値なら捨てる。
// 書くリポジトリのパスは実パスにする(探して見つかるリポジトリと同じに区別するため)。
func migrateV1(st stateRow, legacyGhqRoot fspath.Abs) stateRow {
	next := st
	next.Version = stateVersion
	next.Workspaces = make([]workspaceRow, 0, len(st.Workspaces))
	for _, w := range st.Workspaces {
		repos := []string{}
		if !legacyGhqRoot.IsZero() {
			for _, old := range w.Repos {
				repos = append(repos, realPath(legacyGhqRoot.Join(old).String()))
			}
		}
		w.Repos = repos
		next.Workspaces = append(next.Workspaces, w)
	}
	next.Tasks = make([]taskRow, 0, len(st.Tasks))
	for _, t := range st.Tasks {
		agents := make([]agentRow, 0, len(t.Agents))
		for _, a := range t.Agents {
			a.Repo = realPath(a.RepoDir)
			agents = append(agents, a)
		}
		t.Agents = agents
		if len(t.Checkouts) > 0 {
			checkouts := make([]checkoutRow, 0, len(t.Checkouts))
			for _, c := range t.Checkouts {
				c.Repo = realPath(c.RepoDir)
				checkouts = append(checkouts, c)
			}
			t.Checkouts = checkouts
		}
		next.Tasks = append(next.Tasks, t)
	}
	return next
}

// realPath は p のシンボリックリンクをたどった実パスを返す。たどれなければ(空や、もう無いフォルダ)p のまま。
func realPath(p string) string {
	if p == "" {
		return p
	}
	resolved, err := filepath.EvalSymlinks(p)
	if err != nil {
		return p
	}
	return resolved
}
