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
	"github.com/kukv/tsumugi/internal/fspathtest"
)

// must はテストの準備で値オブジェクトを作るときの補助。失敗したらテストごと落とす。
func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func soloTask() (task.Task, agent.Agent) {
	ws := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	name := must(task.NewName("feature/login"))
	a := agent.New(
		must(agent.ParseID("0193f3a0-0000-7000-8000-000000000002")),
		must(agent.NewName("tsumugi")),
		must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/tsumugi"))),
		must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/kukv/tsumugi"))),
		must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi"))),
		must(branch.NewName("feature/login")),
		must(branch.NewName("main")),
	)
	return task.CreateSolo(must(task.ParseID("0193f3a0-0000-7000-8000-000000000001")), ws, name, a), a
}

func TestSpec(t *testing.T) {
	tk, a := soloTask()
	pluginDir := must(fspath.NewAbs(fspathtest.Path("/support/claude-plugin")))
	got := Spec(tk, a, pluginDir, socket, fspathtest.Path("/Applications/tsumugi.app/Contents/MacOS/tsumugi"))

	wantEnv := []string{
		"WS_SOCKET=" + fspathtest.Path("/support/ws.sock"),
		"WS_TASK_ID=0193f3a0-0000-7000-8000-000000000001",
		"WS_AGENT_ID=0193f3a0-0000-7000-8000-000000000002",
		"WS_WORKTREE=" + fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi"),
		"WS_TASK_DIR=" + fspathtest.Path("/ws/alpha/tasks/feature-login"),
		"WS_ROLE=agent",
		"TSUMUGI_BIN=" + fspathtest.Path("/Applications/tsumugi.app/Contents/MacOS/tsumugi"),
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
	if want := fspathtest.Path("/ws/alpha/tasks/feature-login/.tsumugi-guard-probe"); got.GuardProbe.String() != want {
		t.Errorf("guard probe = %s, want %s", got.GuardProbe, want)
	}
	// 名前がほかの値にも含まれるので、文の中の位置ごと確かめる
	for _, want := range []string{"タスク『feature/login』", "エージェント tsumugi です", "worktree `" + fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi") + "`", "ブランチ `feature/login`", "`tsumugi:agent-rules`"} {
		if !strings.Contains(got.SystemPrompt, want) {
			t.Errorf("system prompt %q does not contain %q", got.SystemPrompt, want)
		}
	}
	if !got.Resume.IsZero() || got.Model != "" {
		t.Errorf("resume = %q, model = %q, want both empty (Manager が入れる)", got.Resume, got.Model)
	}
	if got.PermissionMode != "" || !slices.Equal(got.AllowedTools, []string{"mcp__plugin_tsumugi_ws__*"}) || len(got.DisallowedTools) != 0 {
		t.Errorf("permission mode = %q, allowed = %v, disallowed = %v", got.PermissionMode, got.AllowedTools, got.DisallowedTools)
	}
}

var socket = must(fspath.NewAbs(fspathtest.Path("/support/ws.sock")))

// orchestratedTask は br-cluster と zitadel-tf を選んだタスクと、そのオーケストレーターとエージェント br-cluster。
// タスクには br-cluster の 2 体目（worktree br-cluster-2）もいる。
func orchestratedTask() (task.Task, agent.Agent, agent.Agent) {
	ws := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	name := must(task.NewName("feature/sso"))
	dir := task.DirFor(ws, name)
	checkout := func(owner, n, base string) task.Checkout {
		return task.Checkout{
			Name:     must(agent.NewName(n)),
			Repo:     must(repo.NewPath(fspathtest.Path("/ghq/github.com/" + owner + "/" + n))),
			RepoDir:  must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/" + owner + "/" + n))),
			Worktree: dir.Join(n),
			Base:     must(branch.NewName(base)),
		}
	}
	cs := []task.Checkout{checkout("kukv", "br-cluster", "main"), checkout("bright-room", "zitadel-tf", "develop")}
	o := agent.NewOrchestrator(must(agent.ParseID("0193f3a0-0000-7000-8000-000000000003")), dir)
	tk := task.CreateOrchestrated(must(task.ParseID("0193f3a0-0000-7000-8000-000000000001")), ws, name, o, cs)
	a := agent.New(must(agent.ParseID("0193f3a0-0000-7000-8000-000000000004")), cs[0].Name, cs[0].Repo, cs[0].RepoDir, cs[0].Worktree, must(branch.NewName("feature/sso")), cs[0].Base)
	a2 := agent.New(must(agent.ParseID("0193f3a0-0000-7000-8000-000000000005")), must(agent.NewName("br-cluster-2")), cs[0].Repo, cs[0].RepoDir, dir.Join("br-cluster-2"), must(branch.NewName("feature/sso-2")), cs[0].Base)
	tk.Agents = []agent.Agent{a, a2}
	return tk, o, a
}

func TestSpecOrchestrator(t *testing.T) {
	tk, o, _ := orchestratedTask()
	got := Spec(tk, o, must(fspath.NewAbs(fspathtest.Path("/support/claude-plugin"))), socket, fspathtest.Path("/bin/tsumugi"))

	if got.Cwd != tk.Dir {
		t.Errorf("cwd = %s, want %s", got.Cwd, tk.Dir)
	}
	if got.PermissionMode != "default" {
		t.Errorf("permission mode = %q, want default", got.PermissionMode)
	}
	if !got.GuardProbe.IsZero() {
		t.Errorf("guard probe = %s, want zero (フックはエージェントにしか働かない)", got.GuardProbe)
	}
	// worktree の名前はチェックアウトの順に、続けてエージェントの worktree（br-cluster は重ねない）
	wantDisallowed := []string{
		"Edit", "Write", "NotebookEdit",
		"Bash(git diff *--output*)", "Bash(git log *--output*)", "Bash(git show *--output*)",
		"Bash(git -C br-cluster diff *--output*)", "Bash(git -C br-cluster log *--output*)", "Bash(git -C br-cluster show *--output*)",
		"Bash(git -C zitadel-tf diff *--output*)", "Bash(git -C zitadel-tf log *--output*)", "Bash(git -C zitadel-tf show *--output*)",
		"Bash(git -C br-cluster-2 diff *--output*)", "Bash(git -C br-cluster-2 log *--output*)", "Bash(git -C br-cluster-2 show *--output*)",
	}
	if !slices.Equal(got.DisallowedTools, wantDisallowed) {
		t.Errorf("disallowed = %v\nwant %v", got.DisallowedTools, wantDisallowed)
	}
	wantAllowed := []string{
		"mcp__plugin_tsumugi_ws__*",
		"Bash(git status *)", "Bash(git diff *)", "Bash(git log *)", "Bash(git show *)", "Bash(cat *)", "Bash(ls *)",
		"Bash(git -C br-cluster status *)", "Bash(git -C br-cluster diff *)", "Bash(git -C br-cluster log *)", "Bash(git -C br-cluster show *)",
		"Bash(git -C zitadel-tf status *)", "Bash(git -C zitadel-tf diff *)", "Bash(git -C zitadel-tf log *)", "Bash(git -C zitadel-tf show *)",
		"Bash(git -C br-cluster-2 status *)", "Bash(git -C br-cluster-2 diff *)", "Bash(git -C br-cluster-2 log *)", "Bash(git -C br-cluster-2 show *)",
	}
	if !slices.Equal(got.AllowedTools, wantAllowed) {
		t.Errorf("allowed = %v\nwant %v", got.AllowedTools, wantAllowed)
	}
	wantEnv := []string{
		"WS_SOCKET=" + fspathtest.Path("/support/ws.sock"),
		"WS_TASK_ID=0193f3a0-0000-7000-8000-000000000001",
		"WS_AGENT_ID=0193f3a0-0000-7000-8000-000000000003",
		"WS_ROLE=orchestrator",
		"TSUMUGI_BIN=" + fspathtest.Path("/bin/tsumugi"),
	}
	if !slices.Equal(got.Env, wantEnv) {
		t.Errorf("env = %v, want %v (WS_WORKTREE と WS_TASK_DIR は渡さない)", got.Env, wantEnv)
	}
	want := "あなたはタスク『feature/sso』のオーケストレーターです。" +
		"リポは br-cluster（" + fspathtest.Path("/ghq/github.com/kukv/br-cluster") + "、デフォルトブランチ main）、zitadel-tf（" + fspathtest.Path("/ghq/github.com/bright-room/zitadel-tf") + "、デフォルトブランチ develop）で、それぞれ `" + fspathtest.Path("/ws/alpha/tasks/feature-sso") + "/<名前>` にあります。" +
		"コードは編集せず、エージェントを `ws_spawn` で作って指示し、`ws_msg` でやり取りします。" +
		"作業を始める前に `tsumugi:orchestrator` スキルを使ってください。"
	if got.SystemPrompt != want {
		t.Errorf("system prompt = %q\nwant %q", got.SystemPrompt, want)
	}
}

func TestSpecAgentInOrchestratedTask(t *testing.T) {
	tk, _, a := orchestratedTask()
	got := Spec(tk, a, must(fspath.NewAbs(fspathtest.Path("/support/claude-plugin"))), socket, fspathtest.Path("/bin/tsumugi"))

	if got.Cwd != a.Worktree {
		t.Errorf("cwd = %s, want %s", got.Cwd, a.Worktree)
	}
	if got.PermissionMode != "" || len(got.DisallowedTools) != 0 {
		t.Errorf("permission mode = %q, disallowed = %v, want both empty", got.PermissionMode, got.DisallowedTools)
	}
	if !slices.Equal(got.AllowedTools, []string{"mcp__plugin_tsumugi_ws__*"}) {
		t.Errorf("allowed = %v", got.AllowedTools)
	}
	wantEnv := []string{
		"WS_SOCKET=" + fspathtest.Path("/support/ws.sock"),
		"WS_TASK_ID=0193f3a0-0000-7000-8000-000000000001",
		"WS_AGENT_ID=0193f3a0-0000-7000-8000-000000000004",
		"WS_WORKTREE=" + fspathtest.Path("/ws/alpha/tasks/feature-sso/br-cluster"),
		"WS_TASK_DIR=" + fspathtest.Path("/ws/alpha/tasks/feature-sso"),
		"WS_ROLE=agent",
		"TSUMUGI_BIN=" + fspathtest.Path("/bin/tsumugi"),
	}
	if !slices.Equal(got.Env, wantEnv) {
		t.Errorf("env = %v, want %v", got.Env, wantEnv)
	}
	want := "あなたはタスク『feature/sso』のエージェント br-cluster です。担当は worktree `" + fspathtest.Path("/ws/alpha/tasks/feature-sso/br-cluster") + "` とブランチ `feature/sso` だけです。作業を始める前に `tsumugi:agent-rules` スキルを使ってください。" +
		"指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。"
	if got.SystemPrompt != want {
		t.Errorf("system prompt = %q\nwant %q", got.SystemPrompt, want)
	}
}

func TestSpecSoloUnchanged(t *testing.T) {
	tk, a := soloTask()
	got := Spec(tk, a, must(fspath.NewAbs(fspathtest.Path("/support/claude-plugin"))), socket, fspathtest.Path("/bin/tsumugi"))
	want := "あなたはタスク『feature/login』のエージェント tsumugi です。担当は worktree `" + fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi") + "` とブランチ `feature/login` だけです。作業を始める前に `tsumugi:agent-rules` スキルを使ってください。"
	if got.SystemPrompt != want {
		t.Errorf("system prompt = %q\nwant %q (ソロには ws_msg を案内しない)", got.SystemPrompt, want)
	}
}

// ブランチを切る前のエージェントには、ブランチ名の代わりに ws_branch を案内する。
func TestSpecSoloWithoutBranch(t *testing.T) {
	tk, a := soloTask()
	a.Branch = branch.Name{}
	tk.Agents = []agent.Agent{a}
	plugin := must(fspath.NewAbs(fspathtest.Path("/support/claude-plugin")))
	want := "あなたはタスク『feature/login』のエージェント tsumugi です。担当は worktree `" + fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi") + "` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて `ws_branch` を呼んでください。作業を始める前に `tsumugi:agent-rules` スキルを使ってください。"
	if got := Spec(tk, a, plugin, socket, fspathtest.Path("/bin/tsumugi")).SystemPrompt; got != want {
		t.Errorf("system prompt = %q\nwant %q", got, want)
	}

	// 切る前に昇格したら、報告の送り方も足す
	promoted, err := tk.Promote(agent.NewOrchestrator(agent.NewID(), tk.Dir), nil)
	if err != nil {
		t.Fatal(err)
	}
	want += "指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。"
	if got := Spec(promoted, a, plugin, socket, fspathtest.Path("/bin/tsumugi")).SystemPrompt; got != want {
		t.Errorf("昇格したタスク: system prompt = %q\nwant %q", got, want)
	}
}

// 昇格したタスクの Spec: オーケストレーターの許可に、ソロだったエージェントの worktree と足したリポが入り(重ならない)、
// ソロだったエージェントは、オーケストレーターのいるタスクのエージェントとして起動し直せる。
func TestSpecPromotedTask(t *testing.T) {
	solo, a := soloTask()
	added := task.Checkout{
		Name:     must(agent.NewName("br-cluster")),
		Repo:     must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/br-cluster"))),
		RepoDir:  must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/kukv/br-cluster"))),
		Worktree: solo.Dir.Join("br-cluster"),
		Base:     must(branch.NewName("main")),
	}
	o := agent.NewOrchestrator(must(agent.ParseID("0193f3a0-0000-7000-8000-000000000003")), solo.Dir)
	tk, err := solo.Promote(o, []task.Checkout{added})
	if err != nil {
		t.Fatal(err)
	}
	plugin := must(fspath.NewAbs(fspathtest.Path("/support/claude-plugin")))
	count := func(ss []string, v string) int {
		n := 0
		for _, s := range ss {
			if s == v {
				n++
			}
		}
		return n
	}

	got := Spec(tk, tk.Orchestrator, plugin, socket, fspathtest.Path("/bin/tsumugi"))
	for _, n := range []string{"tsumugi", "br-cluster"} {
		want := "Bash(git -C " + n + " status *)"
		if c := count(got.AllowedTools, want); c != 1 {
			t.Errorf("%q は %d 件 (allowed = %v)", want, c, got.AllowedTools)
		}
	}
	for _, p := range got.AllowedTools {
		if c := count(got.AllowedTools, p); c != 1 {
			t.Errorf("%q が %d 件ある", p, c)
		}
	}
	if !slices.Contains(got.Env, "WS_ROLE=orchestrator") {
		t.Errorf("env = %v", got.Env)
	}

	ag := Spec(tk, tk.Agents[0], plugin, socket, fspathtest.Path("/bin/tsumugi"))
	if ag.Cwd != a.Worktree {
		t.Errorf("cwd = %s, want %s", ag.Cwd, a.Worktree)
	}
	if !slices.Contains(ag.Env, "WS_ROLE=agent") || !slices.Contains(ag.Env, "WS_AGENT_ID="+a.ID.String()) {
		t.Errorf("env = %v", ag.Env)
	}
	if !slices.Equal(ag.AllowedTools, []string{"mcp__plugin_tsumugi_ws__*"}) {
		t.Errorf("allowed = %v", ag.AllowedTools)
	}
	if !strings.Contains(ag.SystemPrompt, "ws_msg") {
		t.Errorf("system prompt = %q (昇格したタスクのエージェントには ws_msg を案内する)", ag.SystemPrompt)
	}
}
