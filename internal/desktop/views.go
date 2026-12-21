package desktop

import (
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// 画面向けの型。JSON の名前(= 生成される TS の名前)は lowerCamelCase にそろえる。
// 一覧は空でも nil にしない(JSON で null にならないように)。

type AgentView struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Repo     string `json:"repo"`
	Branch   string `json:"branch"`
	Worktree string `json:"worktree"`
	Status   string `json:"status"`
}

type TaskView struct {
	ID        string      `json:"id"`
	Name      string      `json:"name"`
	Workspace string      `json:"workspace"`
	Solo      bool        `json:"solo"`
	Agents    []AgentView `json:"agents"`
}

type WorkspaceView struct {
	Name  string     `json:"name"`
	Repos []string   `json:"repos"`
	Tasks []TaskView `json:"tasks"`
}

// ToolView は作業の中の 1 回の道具の呼び出し。Input は JSON の文字列。
type ToolView struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Input   string `json:"input"`
	Output  string `json:"output"`
	IsError bool   `json:"isError"`
	Done    bool   `json:"done"`
}

// ItemView は時系列の 1 項目。Kind ごとに使う項目は timeline.Item と同じ。At は RFC 3339、Input は JSON の文字列。
type ItemView struct {
	Kind       string     `json:"kind"`
	At         string     `json:"at"`
	Role       string     `json:"role"`
	Text       string     `json:"text"`
	RequestID  string     `json:"requestId"`
	ToolName   string     `json:"toolName"`
	Input      string     `json:"input"`
	Permission string     `json:"permission"`
	Tools      []ToolView `json:"tools"`
}

// BlockerView はタスクを閉じるのを妨げるエージェント。Agent はエージェント名。
type BlockerView struct {
	Agent       string   `json:"agent"`
	Worktree    string   `json:"worktree"`
	Uncommitted []string `json:"uncommitted"`
	Unpushed    int      `json:"unpushed"`
}

// SettingsView は設定。DefaultTerminalCommand は「既定に戻す」で使う既定の値で、保存のときは見ない。
type SettingsView struct {
	TerminalCommand        string `json:"terminalCommand"`
	DefaultTerminalCommand string `json:"defaultTerminalCommand"`
}

// CreateTaskInput はタスクを作るときの入力。Base が空ならデフォルトブランチ、FirstMessage が空なら送らない。
type CreateTaskInput struct {
	Workspace    string `json:"workspace"`
	Name         string `json:"name"`
	Repo         string `json:"repo"`
	Base         string `json:"base"`
	FirstMessage string `json:"firstMessage"`
}

// treeView はワークスペースごとに、そこに属するタスクを ts の順で並べる。
func treeView(ws []workspace.Workspace, ts []task.Task, status func(agent.ID) agent.Status) []WorkspaceView {
	out := make([]WorkspaceView, 0, len(ws))
	for _, w := range ws {
		repos := make([]string, 0, len(w.Repos))
		for _, r := range w.Repos {
			repos = append(repos, r.String())
		}
		tasks := []TaskView{}
		for _, t := range ts {
			if t.Workspace == w.Name {
				tasks = append(tasks, taskView(t, status))
			}
		}
		out = append(out, WorkspaceView{Name: w.Name.String(), Repos: repos, Tasks: tasks})
	}
	return out
}

func taskView(t task.Task, status func(agent.ID) agent.Status) TaskView {
	agents := make([]AgentView, 0, len(t.Agents))
	for _, a := range t.Agents {
		agents = append(agents, AgentView{
			ID:       a.ID.String(),
			Name:     a.Name.String(),
			Repo:     a.Repo.String(),
			Branch:   a.Branch.String(),
			Worktree: a.Worktree.String(),
			Status:   string(status(a.ID)),
		})
	}
	return TaskView{ID: t.ID.String(), Name: t.Name.String(), Workspace: t.Workspace.String(), Solo: t.IsSolo(), Agents: agents}
}

func itemViews(items []timeline.Item) []ItemView {
	out := make([]ItemView, 0, len(items))
	for _, it := range items {
		tools := make([]ToolView, 0, len(it.Tools))
		for _, tl := range it.Tools {
			tools = append(tools, ToolView{ID: tl.ID, Name: tl.Name, Input: string(tl.Input), Output: tl.Output, IsError: tl.IsError, Done: tl.Done})
		}
		out = append(out, ItemView{
			Kind:       string(it.Kind),
			At:         it.At.Format(time.RFC3339Nano),
			Role:       string(it.Role),
			Text:       it.Text,
			RequestID:  it.RequestID,
			ToolName:   it.ToolName,
			Input:      string(it.Input),
			Permission: string(it.Permission),
			Tools:      tools,
		})
	}
	return out
}

func blockerViews(bs []task.Blocker) []BlockerView {
	out := make([]BlockerView, 0, len(bs))
	for _, b := range bs {
		uncommitted := make([]string, 0, len(b.Dirtiness.Uncommitted))
		uncommitted = append(uncommitted, b.Dirtiness.Uncommitted...)
		out = append(out, BlockerView{
			Agent:       b.Agent.Name.String(),
			Worktree:    b.Agent.Worktree.String(),
			Uncommitted: uncommitted,
			Unpushed:    b.Dirtiness.Unpushed,
		})
	}
	return out
}
