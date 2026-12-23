package desktop

import (
	"encoding/json"
	"maps"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func TestItemView(t *testing.T) {
	at := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	events := []timeline.Event{
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, Text: "直して"},
		{Kind: timeline.KindToolUse, At: at, ToolUseID: "tu1", ToolName: "Read", Input: json.RawMessage(`{"file_path":"a.go"}`)},
		{Kind: timeline.KindToolResult, At: at, ToolUseID: "tu1", Output: "package a"},
		{Kind: timeline.KindToolUse, At: at, ToolUseID: "tu2", ToolName: "Grep", Input: json.RawMessage(`{"pattern":"x"}`)},
		{Kind: timeline.KindToolUse, At: at, ToolUseID: "tu3", ToolName: timeline.ToolWsSpawn, Input: json.RawMessage(`{"repo":"br-cluster"}`)},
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
		{ID: "tu1", Name: "Read", Label: "Read", Input: `{"file_path":"a.go"}`, Output: "package a", Done: true},
		{ID: "tu2", Name: "Grep", Label: "Grep", Input: `{"pattern":"x"}`},
		{ID: "tu3", Name: timeline.ToolWsSpawn, Label: "エージェントを作る", Input: `{"repo":"br-cluster"}`},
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

	// オーケストレーターの会話では、やり取りの行が相手と本文を持つ
	relay := itemViews(timeline.BuildOrchestrator([]timeline.Event{
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, From: "br-cluster", Text: "終わりました"},
	}, func(string) bool { return false }))
	if len(relay) != 1 || len(relay[0].Tools) != 1 {
		t.Fatalf("relay = %+v", relay)
	}
	if r := relay[0].Tools[0]; r.Peer != "br-cluster" || r.Text != "終わりました" || r.Label != "メッセージが届く" || !r.Done {
		t.Errorf("relay tool = %+v", r)
	}

	empty := itemViews(timeline.Build(nil, func(string) bool { return false }))
	if empty == nil || len(empty) != 0 {
		t.Errorf("empty = %#v, want []", empty)
	}
}

func TestTreeView(t *testing.T) {
	tk, a := soloTask()
	alpha := workspace.Open(tk.Workspace, must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), []repo.Path{a.Repo})
	beta := workspace.Open(must(workspace.NewName("beta")), must(fspath.NewAbs(fspathtest.Path("/ws/beta"))), nil)
	status := func(id agent.ID) agent.Status {
		if id == a.ID {
			return agent.StatusWaiting
		}
		return agent.StatusStopped
	}

	got := treeView([]workspace.Workspace{alpha, beta}, []task.Task{tk}, status, nil)
	if len(got) != 2 || got[0].Name != "alpha" || got[1].Name != "beta" {
		t.Fatalf("tree = %+v", got)
	}
	// ディレクトリは記録のまま出す(今の置き場所から組み立てない)
	if got[0].Dir != fspathtest.Path("/ws/alpha") || got[1].Dir != fspathtest.Path("/ws/beta") {
		t.Errorf("dirs = %q, %q", got[0].Dir, got[1].Dir)
	}
	if len(got[0].Tasks) != 1 || len(got[0].Repos) != 1 || got[0].Repos[0] != fspathtest.Path("/ghq/github.com/kukv/tsumugi") {
		t.Fatalf("alpha = %+v", got[0])
	}
	tv := got[0].Tasks[0]
	if tv.ID != tk.ID.String() || tv.Name != "feature/login" || tv.Workspace != "alpha" || !tv.Solo || len(tv.Agents) != 1 {
		t.Errorf("task = %+v", tv)
	}
	want := AgentView{ID: a.ID.String(), Role: "agent", Name: "tsumugi", Repo: fspathtest.Path("/ghq/github.com/kukv/tsumugi"), RepoPath: fspathtest.Path("/ghq/github.com/kukv/tsumugi"), Branch: "feature/login", Worktree: fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi"), Status: "waiting"}
	if tv.Agents[0] != want {
		t.Errorf("agent = %+v, want %+v", tv.Agents[0], want)
	}
	// 空の一覧も JSON で null にならないよう [] にする
	if got[1].Repos == nil || got[1].Tasks == nil {
		t.Errorf("beta = %#v, want [] for repos and tasks", got[1])
	}
	if empty := treeView(nil, nil, status, nil); empty == nil {
		t.Errorf("empty tree = nil, want []")
	}
}

func TestBlockerView(t *testing.T) {
	tk, a := soloTask()
	blockers := tk.Blockers(map[fspath.Abs]task.Dirtiness{a.Worktree: {Unpushed: 2}})

	got := blockerViews(blockers)
	if len(got) != 1 || got[0].Agent != "tsumugi" || got[0].Worktree != a.Worktree.String() || got[0].Unpushed != 2 {
		t.Fatalf("blockers = %+v", got)
	}
	if got[0].Uncommitted == nil {
		t.Errorf("uncommitted = nil, want []")
	}
}

func TestQuestionItemView(t *testing.T) {
	input := `{"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":"暖色"}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[]}]}`
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindPermission, RequestID: "q1", ToolName: "AskUserQuestion", Input: json.RawMessage(input)},
		{Kind: timeline.KindPermissionResolved, RequestID: "q1", Outcome: timeline.OutcomeAllow, Answers: map[string]string{"色は？": "赤", "果物は？": "りんご"}},
		{Kind: timeline.KindPermission, RequestID: "r1", ToolName: "Bash", Input: json.RawMessage(`{"command":"ls"}`)},
	}, func(string) bool { return false })

	got := itemViews(items)
	if len(got) != 2 || got[0].Kind != "question" || got[0].Permission != "allow" || got[0].RequestID != "q1" {
		t.Fatalf("items = %+v", got)
	}
	want := []QuestionView{
		{Text: "色は？", Header: "色", Options: []OptionView{{Label: "赤", Description: "暖色"}}, Answer: "赤"},
		{Text: "果物は？", Header: "果物", MultiSelect: true, Options: []OptionView{}, Answer: "りんご"},
	}
	if !reflect.DeepEqual(got[0].Questions, want) {
		t.Errorf("questions = %#v, want %#v", got[0].Questions, want)
	}
	// 質問でない項目も questions は [] にする
	if got[1].Kind != "permission" || got[1].Questions == nil || len(got[1].Questions) != 0 {
		t.Errorf("permission = %#v", got[1])
	}
}

func TestAnswerMap(t *testing.T) {
	got := answerMap([]AnswerInput{
		{Question: "色は？", Labels: []string{"赤"}},
		{Question: "果物は？", Labels: []string{"りんご", "みかん"}},
		{Question: "犬は？", Labels: []string{"柴"}, Other: "雑種"},
		{Question: "猫は？", Labels: []string{}, Other: "三毛"},
		{Question: "鳥は？", Labels: []string{}, Other: "  "},
	})
	want := map[string]string{
		"色は？":  "赤",
		"果物は？": "りんご, みかん",
		"犬は？":  "柴, 雑種",
		"猫は？":  "三毛",
		"鳥は？":  "",
	}
	if !maps.Equal(got, want) {
		t.Fatalf("got %#v, want %#v", got, want)
	}
}

func TestTreeViewPutsOrchestratorFirst(t *testing.T) {
	tk, o, a := orchestratedTask()
	stopped := func(agent.ID) agent.Status { return agent.StatusStopped }

	roots := []fspath.Abs{must(fspath.NewAbs(fspathtest.Path("/ghq")))}
	got := taskView(tk, stopped, roots)
	if got.Solo || len(got.Agents) != 3 {
		t.Fatalf("task = %+v, want orchestrator and 2 agents", got)
	}
	wantOrchestrator := AgentView{ID: o.ID.String(), Role: "orchestrator", Name: "orchestrator", Worktree: fspathtest.Path("/ws/alpha/tasks/feature-sso"), Status: "stopped"}
	if got.Agents[0] != wantOrchestrator {
		t.Errorf("agents[0] = %+v, want %+v", got.Agents[0], wantOrchestrator)
	}
	if ag := got.Agents[1]; ag.ID != a.ID.String() || ag.Role != "agent" || ag.Repo != filepath.Join("ghq", "github.com", "kukv", "br-cluster") || ag.RepoPath != fspathtest.Path("/ghq/github.com/kukv/br-cluster") {
		t.Errorf("agents[1] = %+v, want br-cluster", ag)
	}
	if ag := got.Agents[2]; ag.Name != "br-cluster-2" || ag.Role != "agent" {
		t.Errorf("agents[2] = %+v, want br-cluster-2", ag)
	}

	solo, sa := soloTask()
	if got := taskView(solo, stopped, roots); len(got.Agents) != 1 || got.Agents[0].ID != sa.ID.String() || got.Agents[0].Role != "agent" {
		t.Errorf("solo agents = %+v, want the one agent", got.Agents)
	}
}

func TestItemViewCarriesSender(t *testing.T) {
	at := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, From: "br-cluster", Text: "終わりました"},
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, To: "br-cluster", Text: "直して"},
	}, func(string) bool { return false })

	got := itemViews(items)
	if len(got) != 2 {
		t.Fatalf("items = %+v", got)
	}
	if got[0].From != "br-cluster" || got[0].To != "" || got[0].Outgoing {
		t.Errorf("from br-cluster = %+v, want From br-cluster, not outgoing", got[0])
	}
	if got[1].From != "" || got[1].To != "br-cluster" || !got[1].Outgoing {
		t.Errorf("from user = %+v, want To br-cluster, outgoing", got[1])
	}
}

func TestItemViewCarriesFailure(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindToolUse, ToolUseID: "W", ToolName: timeline.ToolWsMsg, Input: json.RawMessage(`{"to":"zitadel-tf","text":"直して"}`)},
		{Kind: timeline.KindToolResult, ToolUseID: "W", Output: "送れません", IsError: true},
	}, func(string) bool { return false })

	got := itemViews(items)
	if len(got) != 1 || got[0].Kind != "message" || got[0].Failure != "送れません" {
		t.Fatalf("items = %+v, want a failed message", got)
	}
}

func TestPullRequestView(t *testing.T) {
	if got := pullRequestView(outcome.PullRequest{}, outcome.PresenceAbsent); got != (PullRequestView{}) {
		t.Errorf("PR 無し = %+v, want 空", got)
	}
	got := pullRequestView(outcome.PullRequest{
		Number: 7, URL: "https://github.com/kukv/tsumugi/pull/7", Title: "fix: a",
		State: outcome.StateDraft, Review: outcome.ReviewChangesRequested, CI: outcome.CIFailure,
	}, outcome.PresencePresent)
	want := PullRequestView{
		Exists: true, Number: 7, URL: "https://github.com/kukv/tsumugi/pull/7", Title: "fix: a",
		State: "draft", Review: "changes_requested", CI: "failure",
	}
	if got != want {
		t.Errorf("PR = %+v, want %+v", got, want)
	}
}

// GitHub のリポジトリでなければ、PR は無い扱いにして NotHosted を立てる
func TestPullRequestViewNotHosted(t *testing.T) {
	got := pullRequestView(outcome.PullRequest{}, outcome.PresenceNotHosted)
	if want := (PullRequestView{NotHosted: true}); got != want {
		t.Errorf("PR = %+v, want %+v", got, want)
	}
}

// エージェントの Repo は置き場所からの見出し。どの置き場所にも入らなければ絶対パス
func TestAgentViewUsesLabel(t *testing.T) {
	stopped := func(agent.ID) agent.Status { return agent.StatusStopped }
	solo, _ := soloTask()
	tests := []struct {
		roots []fspath.Abs
		want  string
	}{
		{[]fspath.Abs{must(fspath.NewAbs(fspathtest.Path("/ghq/github.com")))}, filepath.Join("github.com", "kukv", "tsumugi")},
		{nil, fspathtest.Path("/ghq/github.com/kukv/tsumugi")},
	}
	for _, tt := range tests {
		ag := taskView(solo, stopped, tt.roots).Agents[0]
		if ag.Repo != tt.want || ag.RepoPath != fspathtest.Path("/ghq/github.com/kukv/tsumugi") {
			t.Errorf("roots %v: agent = %+v, want Repo %q", tt.roots, ag, tt.want)
		}
	}
}

func TestChangesView(t *testing.T) {
	got := changesView(outcome.Changes{Files: 2, Added: 30, Deleted: 4, Commits: 1, Uncommitted: 5})
	want := ChangesView{Files: 2, Added: 30, Deleted: 4, Uncommitted: 5, CanOpenPullRequest: true}
	if got != want {
		t.Errorf("changes = %+v, want %+v", got, want)
	}
}

func TestCommandViewsEmptyIsNotNil(t *testing.T) {
	if got := commandViews(nil); got == nil || len(got) != 0 {
		t.Fatalf("commandViews(nil) = %#v, want []CommandView{}", got)
	}
	got := commandViews([]command.Command{{Name: "review", Description: "レビューする", ArgumentHint: "[PR]"}})
	want := []CommandView{{Name: "review", Description: "レビューする", ArgumentHint: "[PR]"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("commandViews = %+v, want %+v", got, want)
	}
}
