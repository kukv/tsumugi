package session

import (
	"context"
	"encoding/json"
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// StartOptions は CLI を起動するときの指定。
type StartOptions struct {
	Cwd          fspath.Abs
	SystemPrompt string
	Model        string          // 空なら付けない
	Resume       agent.SessionID // IsZero なら付けない
	PluginDir    fspath.Abs
	Env          []string // "K=V"。os.Environ() に足す分
	// PermissionMode は --permission-mode に渡す値。空なら付けない。
	PermissionMode  string
	AllowedTools    []string // --allowedTools。空なら付けない
	DisallowedTools []string // --disallowedTools。空なら付けない
	// GuardProbe は起動の前にフックを確かめるときの、worktree の外への Write の宛先(ファイルは作らない)。ゼロ値ならフックを確かめない。
	GuardProbe fspath.Abs
}

// Adapter は CLI ごとの起動方法。実装は infra/claude に置く。
type Adapter interface {
	// Prepare は起動とターミナルで開く前に呼ぶ。OS ごとの指定を足した指定を返す。起動してはいけないとき(フックが働かない等)はエラー。
	Prepare(ctx context.Context, opts StartOptions) (StartOptions, error)
	Start(ctx context.Context, opts StartOptions) (Process, error)
	// TerminalArgv はターミナルで対話的に開くときの、コマンド名から始まる引数を返す。
	TerminalArgv(opts StartOptions) []string
}

// Process は起動済みの CLI のプロセス。
type Process interface {
	// Events はプロセスが終わると閉じる。
	Events() <-chan timeline.Event
	// Commands は使えるコマンドの一覧が取れたら 1 回だけ流し、プロセスが終わると閉じる(取れなければ何も流さずに閉じる)。
	Commands() <-chan []command.Command
	SendUser(text string) error
	Interrupt() error
	RespondPermission(requestID string, allow bool, input json.RawMessage, denyMessage string) error
	// Stop は中断 → stdin を閉じる → timeout 後に kill の順で止める。
	Stop(timeout time.Duration) error
}
