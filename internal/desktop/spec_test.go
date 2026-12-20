package desktop

import (
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// must はテストの準備で値オブジェクトを作るときの補助。失敗したらテストごと落とす。
func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func soloTask() (task.Task, agent.Agent) {
	ws := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs("/ws/alpha")), nil)
	name := must(branch.NewName("feature/login"))
	a := agent.New(
		must(agent.ParseID("0193f3a0-0000-7000-8000-000000000002")),
		must(agent.NewName("tsumugi")),
		must(repo.NewPath("github.com/kukv/tsumugi")),
		must(fspath.NewAbs("/ghq/github.com/kukv/tsumugi")),
		must(fspath.NewAbs("/ws/alpha/tasks/feature-login/tsumugi")),
		name,
		must(branch.NewName("main")),
	)
	return task.CreateSolo(must(task.ParseID("0193f3a0-0000-7000-8000-000000000001")), ws, name, a), a
}

func TestSpec(t *testing.T) {
	tk, a := soloTask()
	pluginDir := must(fspath.NewAbs("/support/claude-plugin"))
	got := Spec(tk, a, pluginDir, "/Applications/tsumugi.app/Contents/MacOS/tsumugi")

	wantEnv := []string{
		"WS_TASK_ID=0193f3a0-0000-7000-8000-000000000001",
		"WS_AGENT_ID=0193f3a0-0000-7000-8000-000000000002",
		"WS_WORKTREE=/ws/alpha/tasks/feature-login/tsumugi",
		"WS_ROLE=agent",
		"TSUMUGI_BIN=/Applications/tsumugi.app/Contents/MacOS/tsumugi",
	}
	if !slices.Equal(got.Env, wantEnv) {
		t.Errorf("env = %v, want %v", got.Env, wantEnv)
	}
	if got.Cwd != a.Worktree {
		t.Errorf("cwd = %s, want %s", got.Cwd, a.Worktree)
	}
	if got.PluginDir != pluginDir {
		t.Errorf("plugin dir = %s, want %s", got.PluginDir, pluginDir)
	}
	// 名前がほかの値にも含まれるので、文の中の位置ごと確かめる
	for _, want := range []string{"タスク『feature/login』", "エージェント tsumugi です", "worktree `/ws/alpha/tasks/feature-login/tsumugi`", "ブランチ `feature/login`", "`tsumugi:agent-rules`"} {
		if !strings.Contains(got.SystemPrompt, want) {
			t.Errorf("system prompt %q does not contain %q", got.SystemPrompt, want)
		}
	}
	if !got.Resume.IsZero() || got.Model != "" {
		t.Errorf("resume = %q, model = %q, want both empty (Manager が入れる)", got.Resume, got.Model)
	}
}
