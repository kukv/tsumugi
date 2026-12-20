package desktop

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

func TestItemView(t *testing.T) {
	at := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	events := []timeline.Event{
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, Text: "直して"},
		{Kind: timeline.KindToolUse, At: at, ToolUseID: "tu1", ToolName: "Read", Input: json.RawMessage(`{"file_path":"a.go"}`)},
		{Kind: timeline.KindToolResult, At: at, ToolUseID: "tu1", Output: "package a"},
		{Kind: timeline.KindToolUse, At: at, ToolUseID: "tu2", ToolName: "Grep", Input: json.RawMessage(`{"pattern":"x"}`)},
		{Kind: timeline.KindPermission, At: at, RequestID: "r1", ToolName: "Bash", Input: json.RawMessage(`{"command":"ls"}`)},
	}
	items := timeline.Build(events, func(string) bool { return true })

	got := itemViews(items)
	if len(got) != 3 {
		t.Fatalf("items = %+v, want message, work, permission", got)
	}
	msg, work, perm := got[0], got[1], got[2]
	if msg.Kind != "message" || msg.Role != "user" || msg.Text != "直して" || msg.At != "2026-12-21T09:00:00Z" {
		t.Errorf("message = %+v", msg)
	}
	if msg.Tools == nil || len(msg.Tools) != 0 {
		t.Errorf("message tools = %#v, want []", msg.Tools)
	}
	wantTools := []ToolView{
		{ID: "tu1", Name: "Read", Input: `{"file_path":"a.go"}`, Output: "package a", Done: true},
		{ID: "tu2", Name: "Grep", Input: `{"pattern":"x"}`},
	}
	if work.Kind != "work" || len(work.Tools) != len(wantTools) {
		t.Fatalf("work = %+v", work)
	}
	for i, want := range wantTools {
		if work.Tools[i] != want {
			t.Errorf("tool[%d] = %+v, want %+v", i, work.Tools[i], want)
		}
	}
	if perm.Kind != "permission" || perm.Permission != "pending" || perm.RequestID != "r1" || perm.ToolName != "Bash" || perm.Input != `{"command":"ls"}` {
		t.Errorf("permission = %+v", perm)
	}
	if perm.Tools == nil {
		t.Errorf("permission tools = nil, want []")
	}

	empty := itemViews(timeline.Build(nil, func(string) bool { return false }))
	if empty == nil || len(empty) != 0 {
		t.Errorf("empty = %#v, want []", empty)
	}
}

func TestTreeView(t *testing.T) {
	tk, a := soloTask()
	alpha := workspace.Open(tk.Workspace, must(fspath.NewAbs("/ws/alpha")), []repo.Path{a.Repo})
	beta := workspace.Open(must(workspace.NewName("beta")), must(fspath.NewAbs("/ws/beta")), nil)
	status := func(id agent.ID) agent.Status {
		if id == a.ID {
			return agent.StatusWaiting
		}
		return agent.StatusStopped
	}

	got := treeView([]workspace.Workspace{alpha, beta}, []task.Task{tk}, status)
	if len(got) != 2 || got[0].Name != "alpha" || got[1].Name != "beta" {
		t.Fatalf("tree = %+v", got)
	}
	if len(got[0].Tasks) != 1 || len(got[0].Repos) != 1 || got[0].Repos[0] != "github.com/kukv/tsumugi" {
		t.Fatalf("alpha = %+v", got[0])
	}
	tv := got[0].Tasks[0]
	if tv.ID != tk.ID.String() || tv.Name != "feature/login" || tv.Workspace != "alpha" || !tv.Solo || len(tv.Agents) != 1 {
		t.Errorf("task = %+v", tv)
	}
	want := AgentView{ID: a.ID.String(), Name: "tsumugi", Repo: "github.com/kukv/tsumugi", Branch: "feature/login", Worktree: "/ws/alpha/tasks/feature-login/tsumugi", Status: "waiting"}
	if tv.Agents[0] != want {
		t.Errorf("agent = %+v, want %+v", tv.Agents[0], want)
	}
	// 空の一覧も JSON で null にならないよう [] にする
	if got[1].Repos == nil || got[1].Tasks == nil {
		t.Errorf("beta = %#v, want [] for repos and tasks", got[1])
	}
	if empty := treeView(nil, nil, status); empty == nil {
		t.Errorf("empty tree = nil, want []")
	}
}

func TestBlockerView(t *testing.T) {
	tk, a := soloTask()
	blockers := tk.Blockers(map[agent.ID]task.Dirtiness{a.ID: {Unpushed: 2}})

	got := blockerViews(blockers)
	if len(got) != 1 || got[0].Agent != "tsumugi" || got[0].Worktree != a.Worktree.String() || got[0].Unpushed != 2 {
		t.Fatalf("blockers = %+v", got)
	}
	if got[0].Uncommitted == nil {
		t.Errorf("uncommitted = nil, want []")
	}
}
