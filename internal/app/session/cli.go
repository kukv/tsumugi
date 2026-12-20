package session

import (
	"context"
	"encoding/json"
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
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
}

// Adapter は CLI ごとの起動方法。実装は infra/claude に置く。
type Adapter interface {
	Start(ctx context.Context, opts StartOptions) (Process, error)
	// TerminalArgv はターミナルで対話的に開くときの引数(コマンド名は含まない)を返す。
	TerminalArgv(opts StartOptions) []string
}

// Process は起動済みの CLI のプロセス。
type Process interface {
	// Events はプロセスが終わると閉じる。
	Events() <-chan timeline.Event
	SendUser(text string) error
	Interrupt() error
	RespondPermission(requestID string, allow bool, input json.RawMessage, denyMessage string) error
	// Stop は中断 → stdin を閉じる → timeout 後に kill の順で止める。
	Stop(timeout time.Duration) error
}
