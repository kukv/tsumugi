package desktop

import (
	"fmt"
	"slices"
	"strings"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// wsTools は同梱プラグインの MCP サーバー ws の道具すべて。確認なしで呼べるように全員に許可する。
const wsTools = "mcp__plugin_tsumugi_ws__*"

var (
	// orchestratorDisallowed はオーケストレーターに使わせない道具。git の --output はファイルを書けるので拒否する。
	orchestratorDisallowed = []string{"Edit", "Write", "NotebookEdit", "Bash(git diff*--output*)", "Bash(git log*--output*)", "Bash(git show*--output*)"}
	// orchestratorAllowed はオーケストレーターが確認なしで使える道具。書き込みや実行のできるコマンドは入れない。
	orchestratorAllowed = []string{wsTools, "Bash(git status*)", "Bash(git diff*)", "Bash(git log*)", "Bash(git show*)", "Bash(cat *)", "Bash(ls *)"}
)

// Spec はエージェントかオーケストレーターを起動するときの指定を組む。Resume は session.Manager が入れる。
// socket はアプリの ws のソケットで、同梱プラグインの MCP サーバーが WS_SOCKET として使う。
// selfBin はこのアプリの実行ファイルで、同梱プラグインのフックが "$TSUMUGI_BIN" hook として呼ぶ。
func Spec(t task.Task, a agent.Agent, pluginDir, socket fspath.Abs, selfBin string) session.StartOptions {
	if a.Role.IsOrchestrator() {
		return session.StartOptions{
			Cwd:          t.Dir,
			SystemPrompt: orchestratorPrompt(t),
			PluginDir:    pluginDir,
			Env: []string{
				"WS_SOCKET=" + socket.String(),
				"WS_TASK_ID=" + t.ID.String(),
				"WS_AGENT_ID=" + a.ID.String(),
				"WS_ROLE=orchestrator",
				"TSUMUGI_BIN=" + selfBin,
			},
			PermissionMode:  "default",
			AllowedTools:    slices.Clone(orchestratorAllowed),
			DisallowedTools: slices.Clone(orchestratorDisallowed),
		}
	}
	return session.StartOptions{
		Cwd:          a.Worktree,
		SystemPrompt: rolePrompt(t, a),
		PluginDir:    pluginDir,
		Env: []string{
			"WS_SOCKET=" + socket.String(),
			"WS_TASK_ID=" + t.ID.String(),
			"WS_AGENT_ID=" + a.ID.String(),
			"WS_WORKTREE=" + a.Worktree.String(),
			"WS_TASK_DIR=" + t.Dir.String(),
			"WS_ROLE=agent",
			"TSUMUGI_BIN=" + selfBin,
		},
		AllowedTools: []string{wsTools},
	}
}

// rolePrompt は --append-system-prompt で渡すエージェントの役割の指示(初版)。
// オーケストレーターのいるタスクでだけ、報告の送り方を足す(ソロには ws_msg を案内しない)。
func rolePrompt(t task.Task, a agent.Agent) string {
	p := fmt.Sprintf("あなたはタスク『%s』のエージェント %s です。担当は worktree `%s` とブランチ `%s` だけです。作業を始める前に `tsumugi:agent-rules` スキルを使ってください。",
		t.Name, a.Name, a.Worktree, a.Branch)
	if t.IsOrchestrated() {
		p += "指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。"
	}
	return p
}

// orchestratorPrompt はオーケストレーターの役割の指示(初版)。リポは「名前（フルパス）」で並べる。
func orchestratorPrompt(t task.Task) string {
	repos := make([]string, len(t.Checkouts))
	for i, c := range t.Checkouts {
		repos[i] = fmt.Sprintf("%s（%s）", c.Name, c.Repo)
	}
	return fmt.Sprintf("あなたはタスク『%s』のオーケストレーターです。リポは %sで、それぞれ `%s/<名前>` にあります。コードは編集せず、エージェントを `ws_spawn` で作って指示し、`ws_msg` でやり取りします。作業を始める前に `tsumugi:orchestrator` スキルを使ってください。",
		t.Name, strings.Join(repos, "、"), t.Dir)
}
