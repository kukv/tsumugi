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

// オーケストレーターの縛り（試作 docs/fixtures/orchestrator-spike の 6 と 7 で確かめた形）。
// サブコマンドの後ろに空白を置く（`git diff*` は `git difftool -x` にも当たる）。git の --output はファイルを書けるので拒否する。
// worktree の git は `git -C <名前>` で読むので、名前ごとにパターンを足す。`git -C * diff*` のように途中に * を置くと、
// * がサブコマンドまで飲み込み `git -C a commit -m diff` に当たるので使わない。
var (
	orchestratorDisallowed = []string{"Edit", "Write", "NotebookEdit", "Bash(git diff *--output*)", "Bash(git log *--output*)", "Bash(git show *--output*)"}
	orchestratorAllowed    = []string{wsTools, "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)", "Bash(git show *)", "Bash(cat *)", "Bash(ls *)"}
)

// orchestratorTools はオーケストレーターの許可と拒否の一覧を返す。
// 起動した時点の worktree の名前（タスクのディレクトリから見た相対の名前）ごとに、git -C の許可と拒否を足す。
func orchestratorTools(t task.Task) (allowed, disallowed []string) {
	allowed = slices.Clone(orchestratorAllowed)
	disallowed = slices.Clone(orchestratorDisallowed)
	for _, n := range worktreeNames(t) {
		for _, sub := range []string{"status", "diff", "log", "show"} {
			allowed = append(allowed, fmt.Sprintf("Bash(git -C %s %s *)", n, sub))
		}
		for _, sub := range []string{"diff", "log", "show"} {
			disallowed = append(disallowed, fmt.Sprintf("Bash(git -C %s %s *--output*)", n, sub))
		}
	}
	return allowed, disallowed
}

// worktreeNames はチェックアウトの名前の順に、続けてエージェントの名前を、重ねずに返す。
// worktree のディレクトリ名はエージェントの名前と同じ。許可のパターンに検証済みの名前だけが入るよう、パスからは取らない。
func worktreeNames(t task.Task) []string {
	var names []string
	add := func(n string) {
		if !slices.Contains(names, n) {
			names = append(names, n)
		}
	}
	for _, c := range t.Checkouts {
		add(c.Name.String())
	}
	for _, a := range t.Agents {
		add(a.Name.String())
	}
	return names
}

// Spec はエージェントかオーケストレーターを起動するときの指定を組む。Resume は session.Manager が入れる。
// socket はアプリの ws のソケットで、同梱プラグインの MCP サーバーが WS_SOCKET として使う。
// selfBin はこのアプリの実行ファイルで、TSUMUGI_BIN として渡す。同梱プラグインは書き出すときに絶対パスを埋め込むので使わないが、
// 利用者が書き換えて残した古い hooks.json("$TSUMUGI_BIN" hook)が動き続けるようにする。
func Spec(t task.Task, a agent.Agent, pluginDir, socket fspath.Abs, selfBin string) session.StartOptions {
	if a.Role.IsOrchestrator() {
		allowed, disallowed := orchestratorTools(t)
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
			AllowedTools:    allowed,
			DisallowedTools: disallowed,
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
		// タスクのディレクトリの中で worktree の外。フックが拒否するはずの宛先
		GuardProbe: t.Dir.Join(".tsumugi-guard-probe"),
	}
}

// rolePrompt は --append-system-prompt で渡すエージェントの役割の指示(初版)。
// オーケストレーターのいるタスクでだけ、報告の送り方を足す(ソロには ws_msg を案内しない)。
func rolePrompt(t task.Task, a agent.Agent) string {
	p := fmt.Sprintf("あなたはタスク『%s』のエージェント %s です。担当は worktree `%s` とブランチ `%s` だけです。", t.Name, a.Name, a.Worktree, a.Branch)
	if a.Branch.IsZero() {
		p = fmt.Sprintf("あなたはタスク『%s』のエージェント %s です。担当は worktree `%s` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて `ws_branch` を呼んでください。", t.Name, a.Name, a.Worktree)
	}
	p += "作業を始める前に `tsumugi:agent-rules` スキルを使ってください。"
	if t.IsOrchestrated() {
		p += "指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。"
	}
	return p
}

// orchestratorPrompt はオーケストレーターの役割の指示(初版)。リポは「名前（フルパス、デフォルトブランチ <base>）」で並べる。
func orchestratorPrompt(t task.Task) string {
	repos := make([]string, len(t.Checkouts))
	for i, c := range t.Checkouts {
		repos[i] = fmt.Sprintf("%s（%s、デフォルトブランチ %s）", c.Name, c.Repo, c.Base)
	}
	return fmt.Sprintf("あなたはタスク『%s』のオーケストレーターです。リポは %sで、それぞれ `%s/<名前>` にあります。コードは編集せず、エージェントを `ws_spawn` で作って指示し、`ws_msg` でやり取りします。作業を始める前に `tsumugi:orchestrator` スキルを使ってください。",
		t.Name, strings.Join(repos, "、"), t.Dir)
}
