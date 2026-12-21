package desktop

import (
	"fmt"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// Spec はソロのエージェントを起動するときの指定を組む。Resume は session.Manager が入れる。
// selfBin はこのアプリの実行ファイルで、同梱プラグインのフックが "$TSUMUGI_BIN" hook として呼ぶ。
func Spec(t task.Task, a agent.Agent, pluginDir fspath.Abs, selfBin string) session.StartOptions {
	return session.StartOptions{
		Cwd:          a.Worktree,
		SystemPrompt: rolePrompt(t, a),
		PluginDir:    pluginDir,
		Env: []string{
			"WS_TASK_ID=" + t.ID.String(),
			"WS_AGENT_ID=" + a.ID.String(),
			"WS_WORKTREE=" + a.Worktree.String(),
			"WS_ROLE=agent",
			"TSUMUGI_BIN=" + selfBin,
		},
	}
}

// rolePrompt は --append-system-prompt で渡す役割の指示(ソロのエージェント、初版)。
func rolePrompt(t task.Task, a agent.Agent) string {
	return fmt.Sprintf("あなたはタスク『%s』のエージェント %s です。担当は worktree `%s` とブランチ `%s` だけです。作業を始める前に `tsumugi:agent-rules` スキルを使ってください。",
		t.Name, a.Name, a.Worktree, a.Branch)
}
