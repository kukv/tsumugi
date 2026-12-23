package claude

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// probeStopTimeout は一覧を受け取ったあと、claude が自分から終わるのを待つ上限。過ぎたら kill する。
const probeStopTimeout = 2 * time.Second

// ProbeArgs は使えるコマンドの一覧を取るためだけに起動するときの引数(コマンド名は含まない)。
// フック(SessionStart など)と MCP サーバーを読まず、セッションも残さない。スキルとコマンドの設定は普段どおり読む。
func ProbeArgs(pluginDir fspath.Abs) []string {
	return []string{
		"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--settings", `{"disableAllHooks":true}`, "--strict-mcp-config", "--no-session-persistence",
		"--plugin-dir", pluginDir.String(),
	}
}

// ProbeCommands は claude を一覧を取るためだけに起動し、initialize の返事のコマンドの一覧を返して止める。
// モデルは呼ばない。返事の前に終わったか ctx が終わったら、エラーを返す。
func (a *Adapter) ProbeCommands(ctx context.Context, cwd, pluginDir fspath.Abs) ([]command.Command, error) {
	// claude.ai のコネクタは MCP の設定の外から読まれるので、環境変数で別に止める
	opts := session.StartOptions{Cwd: cwd, Env: []string{"ENABLE_CLAUDEAI_MCP_SERVERS=false"}}
	// エージェントと同じく OS ごとの指定を足す(Windows では Git Bash の場所)
	opts, err := platformOptions(opts)
	if err != nil {
		return nil, err
	}
	p, err := a.start(ctx, ProbeArgs(pluginDir), opts, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = p.Stop(probeStopTimeout) }()
	// 記録は使わないが、読まないと読み手が詰まるので捨て続ける(Stop で閉じる)
	go func() {
		for range p.Events() {
		}
	}()
	select {
	case cmds, ok := <-p.Commands():
		if !ok {
			return nil, errors.New("claude がコマンドの一覧を返さずに終わりました")
		}
		return cmds, nil
	case <-ctx.Done():
		return nil, fmt.Errorf("claude からコマンドの一覧が届きません: %w", ctx.Err())
	}
}
