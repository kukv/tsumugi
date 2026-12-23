package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

const (
	notFoundMessage = "見つかりません"
	internalMessage = "予期しないエラーが起きました"
)

// errorBody は画面に返すエラーの形。
type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// needBaseBody は need_base のときだけ、ブランチを選ぶリポと候補のブランチを添える。候補が無くても [] で返す。
// Repo は置き場所からの見出し、RepoPath は選んだリポと突き合わせる本体の絶対パス。
type needBaseBody struct {
	errorBody
	Repo       string   `json:"repo"`
	RepoPath   string   `json:"repoPath"`
	Candidates []string `json:"candidates"`
}

// fetchFailedBody は fetch_failed のときだけ、取得できなかったリポと、同じ順にそれぞれの理由を添える。空でも [] で返す。
type fetchFailedBody struct {
	errorBody
	Repos   []string `json:"repos"`
	Reasons []string `json:"reasons"`
}

// ErrorMarshaler は application.ServiceOptions の MarshalError に渡す関数を返す。
// need_base の見出しを作るため、呼ばれるたびに設定からリポジトリの置き場所を読む(読めなければ見出しは絶対パスになる)。
func ErrorMarshaler(st *appsettings.Service) func(error) []byte {
	return func(err error) []byte {
		cur, loadErr := st.Get(context.Background())
		if loadErr != nil {
			slog.Error("エラーの見出しに使う設定を読めません", "err", loadErr)
		}
		return MarshalError(err, cur.Locations.RepoRoots)
	}
}

// MarshalError はサービスのメソッドが返したエラーを {"code","message"} の JSON にする。
// エラーと code の対応はここ 1 か所に置く。roots はリポジトリの置き場所で、need_base の見出しに使う。
func MarshalError(err error, roots []fspath.Abs) []byte {
	var needBase *apptask.NeedBaseError
	var fetchFailed *apptask.FetchFailedError
	// NeedBaseError と FetchFailedError は ErrConflict を Unwrap するので、ErrConflict より先に見る
	if errors.As(err, &needBase) {
		candidates := make([]string, 0, len(needBase.Candidates))
		for _, c := range needBase.Candidates {
			candidates = append(candidates, c.String())
		}
		return encode(needBaseBody{errorBody: errorBody{Code: "need_base", Message: err.Error()}, Repo: repo.Label(needBase.Repo, roots), RepoPath: needBase.Repo.String(), Candidates: candidates})
	}
	if errors.As(err, &fetchFailed) {
		repos := make([]string, 0, len(fetchFailed.Repos))
		reasons := make([]string, 0, len(fetchFailed.Repos))
		for i, r := range fetchFailed.Repos {
			repos = append(repos, r.String())
			reasons = append(reasons, fetchFailed.Causes[i].Error())
		}
		return encode(fetchFailedBody{errorBody: errorBody{Code: "fetch_failed", Message: err.Error()}, Repos: repos, Reasons: reasons})
	}
	switch {
	case errors.Is(err, domain.ErrValidation):
		return encode(errorBody{Code: "validation", Message: err.Error()})
	case errors.Is(err, domain.ErrConflict):
		return encode(errorBody{Code: "conflict", Message: err.Error()})
	case errors.Is(err, domain.ErrNotFound):
		return encode(errorBody{Code: "not_found", Message: notFoundMessage})
	default:
		// OS や外部コマンドのエラー文は画面に出さず、ログにだけ残す
		slog.Error("予期しないエラー", "err", err)
		return encode(errorBody{Code: "internal", Message: internalMessage})
	}
}

// encode は v を JSON にする。文字列と文字列の列しか持たないので失敗しない。
func encode(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}
