package orchestration_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app/orchestration"
	"github.com/kukv/tsumugi/internal/app/orchestration/orchestrationtest"
	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

var now = time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func newAgent(name string) agent.Agent {
	dir := must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login/" + name)))
	return agent.New(agent.NewID(), must(agent.NewName(name)), must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/"+name))),
		must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/kukv/"+name))), dir, must(branch.NewName("fix-login")), must(branch.NewName("main")))
}

// teamTask はオーケストレーターと br-cluster・zitadel-tf のエージェントがいるタスク。
func teamTask() task.Task {
	return task.Task{
		ID:           task.NewID(),
		Name:         must(task.NewName("fix-login")),
		Dir:          must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login"))),
		Mode:         task.ModeOrchestrated,
		Orchestrator: agent.NewOrchestrator(agent.NewID(), must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login")))),
		Agents:       []agent.Agent{newAgent("br-cluster"), newAgent("zitadel-tf")},
	}
}

func soloTask() task.Task {
	return task.Task{
		ID:     task.NewID(),
		Name:   must(task.NewName("solo")),
		Dir:    must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/solo"))),
		Mode:   task.ModeSolo,
		Agents: []agent.Agent{newAgent("tsumugi")},
	}
}

type env struct {
	svc      *orchestration.Service
	log      *orchestrationtest.Log
	spawner  *orchestrationtest.Spawner
	sessions *orchestrationtest.Sessions
	timeline *orchestrationtest.Timeline
}

func newEnv(tasks ...task.Task) *env {
	log := &orchestrationtest.Log{}
	e := &env{
		log:      log,
		spawner:  &orchestrationtest.Spawner{Log: log},
		sessions: &orchestrationtest.Sessions{Log: log},
		timeline: &orchestrationtest.Timeline{},
	}
	e.svc = orchestration.NewService(orchestration.Deps{
		Tasks:    &tasktest.Repository{Items: tasks},
		Spawner:  e.spawner,
		Sessions: e.sessions,
		Timeline: e.timeline,
		Now:      func() time.Time { return now },
	})
	return e
}

// message は From・To つきの、利用者の側のメッセージの記録。
func message(from, to, text string) timeline.Event {
	return timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: from, To: to, Text: text, At: now}
}

// queued は Manager.Deliver が「記録して溜めたが、起動か送信に失敗した」ときに返す形のエラー。
func queued() error {
	return fmt.Errorf("%w: %w", session.ErrQueued, errors.New("起動できません"))
}

func TestSpawnDeliversFirstInstruction(t *testing.T) {
	tk := teamTask()
	e := newEnv(tk)
	created := newAgent("structure")
	e.spawner.Agent = created

	br, err := branch.NewName("align-url")
	if err != nil {
		t.Fatal(err)
	}
	got, err := e.svc.Spawn(context.Background(), tk.Orchestrator.ID, orchestration.SpawnInput{Repo: fspathtest.Path("/ghq/github.com/kukv/structure"), Branch: br, Instruction: "README を直して"})
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != created.ID {
		t.Fatalf("agent = %+v", got)
	}
	calls := e.log.Calls()
	if !slices.Equal(e.log.Methods(), []string{"Spawn", "Deliver"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}
	if sp := calls[0]; sp.Task != tk.ID || sp.Ref != fspathtest.Path("/ghq/github.com/kukv/structure") || sp.Branch != br {
		t.Fatalf("Spawn = %+v", sp)
	}
	if d := calls[1]; d.Agent != created.ID || !reflect.DeepEqual(d.Event, message("orchestrator", "", "README を直して")) {
		t.Fatalf("Deliver = %+v", d)
	}
}

func TestBranchCutsForCaller(t *testing.T) {
	tk := teamTask()
	e := newEnv(tk)
	br := must(branch.NewName("align-url"))

	got, err := e.svc.Branch(context.Background(), tk.Agents[1].ID, br)
	if err != nil || got != br {
		t.Fatalf("Branch = %q, %v", got, err)
	}
	calls := e.log.Calls()
	if len(calls) != 1 || calls[0].Method != "CutBranch" || calls[0].Task != tk.ID || calls[0].Agent != tk.Agents[1].ID || calls[0].Branch != br {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestBranchByUnknownAgent(t *testing.T) {
	e := newEnv(teamTask())
	if _, err := e.svc.Branch(context.Background(), agent.NewID(), must(branch.NewName("align-url"))); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v", err)
	}
	if calls := e.log.Calls(); len(calls) != 0 {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestSpawnByAgentIsRejected(t *testing.T) {
	tk := teamTask()
	e := newEnv(tk)

	_, err := e.svc.Spawn(context.Background(), tk.Agents[0].ID, orchestration.SpawnInput{Repo: "br-cluster", Instruction: "増やして"})
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want ErrConflict", err)
	}
	if calls := e.log.Calls(); len(calls) != 0 {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestSpawnPassesSpawnerError(t *testing.T) {
	tk := teamTask()
	e := newEnv(tk)
	e.spawner.Err = fmt.Errorf("%w: エージェントは 5 体までです", domain.ErrConflict)

	if _, err := e.svc.Spawn(context.Background(), tk.Orchestrator.ID, orchestration.SpawnInput{Repo: "br-cluster", Instruction: "増やして"}); !errors.Is(err, e.spawner.Err) {
		t.Fatalf("err = %v", err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Spawn"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}
}

// エージェントを作ったあとで最初の指示を届けられなかったときは、作ったことと、やり直さないことを伝える。
func TestSpawnReportsCreatedAgentWhenDeliverFails(t *testing.T) {
	tk := teamTask()

	// 溜めてある: 次に起動したときに届く
	e := newEnv(tk)
	e.spawner.Agent = newAgent("structure")
	e.sessions.DeliverErr = queued()
	_, err := e.svc.Spawn(context.Background(), tk.Orchestrator.ID, orchestration.SpawnInput{Repo: "structure", Instruction: "直して"})
	if !errors.Is(err, session.ErrQueued) {
		t.Fatalf("err = %v, want ErrQueued", err)
	}
	for _, want := range []string{"structure を作りました", "溜めてあり", "ws_spawn をやり直さないで"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("err = %q, want %q", err, want)
		}
	}

	// 記録の前に失敗した: 溜まっていないので ws_msg で送り直してもらう
	e = newEnv(tk)
	e.spawner.Agent = newAgent("structure")
	e.sessions.DeliverErr = errors.New("書けません")
	_, err = e.svc.Spawn(context.Background(), tk.Orchestrator.ID, orchestration.SpawnInput{Repo: "structure", Instruction: "直して"})
	if err == nil || errors.Is(err, session.ErrQueued) || !errors.Is(err, e.sessions.DeliverErr) {
		t.Fatalf("err = %v", err)
	}
	for _, want := range []string{"structure を作りました", "届けられませんでした", "ws_spawn はやり直さず", "ws_msg"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("err = %q, want %q", err, want)
		}
	}
}

func TestMessageRoutes(t *testing.T) {
	tk := teamTask()
	br := tk.Agents[0]

	// エージェント → orchestrator
	e := newEnv(tk)
	if err := e.svc.Message(context.Background(), br.ID, agent.OrchestratorName(), "終わりました"); err != nil {
		t.Fatal(err)
	}
	if calls := e.log.Calls(); len(calls) != 1 || calls[0].Method != "Deliver" || calls[0].Agent != tk.Orchestrator.ID ||
		!reflect.DeepEqual(calls[0].Event, message("br-cluster", "", "終わりました")) {
		t.Fatalf("calls = %+v", calls)
	}

	// orchestrator → エージェント
	e = newEnv(tk)
	if err := e.svc.Message(context.Background(), tk.Orchestrator.ID, br.Name, "直して"); err != nil {
		t.Fatal(err)
	}
	if calls := e.log.Calls(); len(calls) != 1 || calls[0].Agent != br.ID || !reflect.DeepEqual(calls[0].Event, message("orchestrator", "", "直して")) {
		t.Fatalf("calls = %+v", calls)
	}

	// エージェント → 別のエージェント
	e = newEnv(tk)
	if err := e.svc.Message(context.Background(), br.ID, tk.Agents[1].Name, "やあ"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("err = %v, want ErrValidation", err)
	}
	if calls := e.log.Calls(); len(calls) != 0 {
		t.Fatalf("calls = %+v", calls)
	}

	// どのタスクにもいない送り手
	if err := e.svc.Message(context.Background(), agent.NewID(), agent.OrchestratorName(), "やあ"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}

// 記録して溜めたあとの失敗は ErrQueued のまま返し、送り手が送り直さないと分かるようにする。記録の前の失敗はそのまま返す。
func TestMessageDistinguishesQueued(t *testing.T) {
	tk := teamTask()
	e := newEnv(tk)
	e.sessions.DeliverErr = queued()
	if err := e.svc.Message(context.Background(), tk.Agents[0].ID, agent.OrchestratorName(), "終わりました"); !errors.Is(err, session.ErrQueued) {
		t.Fatalf("err = %v, want ErrQueued", err)
	}

	// 宛先がターミナルで操作中で溜めただけのときも、そのまま返す(ws_msg が溜めたことを伝えるため)
	e.sessions.DeliverErr = session.ErrQueuedInTerminal
	if err := e.svc.Message(context.Background(), tk.Agents[0].ID, agent.OrchestratorName(), "終わりました"); !errors.Is(err, session.ErrQueuedInTerminal) {
		t.Fatalf("err = %v, want ErrQueuedInTerminal", err)
	}

	retired := fmt.Errorf("%w: 閉じているタスクです", domain.ErrConflict)
	e.sessions.DeliverErr = retired
	err := e.svc.Message(context.Background(), tk.Agents[0].ID, agent.OrchestratorName(), "終わりました")
	if !errors.Is(err, retired) || errors.Is(err, session.ErrQueued) {
		t.Fatalf("err = %v", err)
	}
}

func TestMembersListsAgentsWithStatus(t *testing.T) {
	tk := teamTask()
	e := newEnv(tk)
	e.sessions.Statuses = map[agent.ID]agent.Status{tk.Agents[0].ID: agent.StatusWorking, tk.Orchestrator.ID: agent.StatusIdle}

	// 誰が呼んでも、オーケストレーターを除いた同じタスクのエージェント
	for _, caller := range []agent.ID{tk.Orchestrator.ID, tk.Agents[1].ID} {
		got, err := e.svc.Members(context.Background(), caller)
		if err != nil {
			t.Fatal(err)
		}
		want := []orchestration.Member{
			{Agent: tk.Agents[0], Status: agent.StatusWorking},
			{Agent: tk.Agents[1], Status: agent.StatusStopped},
		}
		if !slices.Equal(got, want) {
			t.Fatalf("members = %+v", got)
		}
	}

	// エージェントのいないタスクは空(nil でない)
	empty := teamTask()
	empty.Agents = []agent.Agent{}
	e = newEnv(empty)
	got, err := e.svc.Members(context.Background(), empty.Orchestrator.ID)
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("members = %#v, %v", got, err)
	}

	if _, err := e.svc.Members(context.Background(), agent.NewID()); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}

func TestSendFromUserCopiesToOrchestrator(t *testing.T) {
	tk := teamTask()
	br := tk.Agents[0]

	// オーケストレーターのいるタスクのエージェント: 送ってから、オーケストレーターに知らせる
	e := newEnv(tk)
	if err := e.svc.SendFromUser(context.Background(), br.ID, "ここも見て"); err != nil {
		t.Fatal(err)
	}
	calls := e.log.Calls()
	if !slices.Equal(e.log.Methods(), []string{"Send", "Deliver"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}
	if s := calls[0]; s.Agent != br.ID || s.Text != "ここも見て" {
		t.Fatalf("Send = %+v", s)
	}
	if d := calls[1]; d.Agent != tk.Orchestrator.ID || !reflect.DeepEqual(d.Event, message("", "br-cluster", "ここも見て")) {
		t.Fatalf("Deliver = %+v", d)
	}

	// オーケストレーター本人に送る: 知らせない
	e = newEnv(tk)
	if err := e.svc.SendFromUser(context.Background(), tk.Orchestrator.ID, "進めて"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}

	// ソロ: Send だけ
	solo := soloTask()
	e = newEnv(solo)
	if err := e.svc.SendFromUser(context.Background(), solo.Agents[0].ID, "直して"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}
}

func TestSendFromUserErrors(t *testing.T) {
	tk := teamTask()
	br := tk.Agents[0]

	// 送れなければ知らせない
	e := newEnv(tk)
	e.sessions.SendErr = session.ErrInTerminal
	if err := e.svc.SendFromUser(context.Background(), br.ID, "ここも見て"); !errors.Is(err, session.ErrInTerminal) {
		t.Fatalf("err = %v", err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}

	// Send が通ったら、知らせが溜まっただけでも(オーケストレーターがターミナルで操作中を含む)、記録の前に失敗しても成功にする
	// (エージェントには届いているので、エラーを返すと利用者が送り直して二重に届く)
	for _, copyErr := range []error{queued(), session.ErrQueuedInTerminal, errors.New("書けません")} {
		e = newEnv(tk)
		e.sessions.DeliverErr = copyErr
		if err := e.svc.SendFromUser(context.Background(), br.ID, "ここも見て"); err != nil {
			t.Fatalf("知らせの失敗 %v: err = %v", copyErr, err)
		}
		if !slices.Equal(e.log.Methods(), []string{"Send", "Deliver"}) {
			t.Fatalf("calls = %v", e.log.Methods())
		}
	}

	// 知らないエージェント
	if err := e.svc.SendFromUser(context.Background(), agent.NewID(), "やあ"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}

// 本文の無いメッセージや指示は「［X より］」だけが届くので断る。ws_spawn ではエージェントも作らない。
func TestRejectsEmptyText(t *testing.T) {
	tk := teamTask()
	for _, text := range []string{"", " \n\t　"} {
		e := newEnv(tk)
		e.spawner.Agent = newAgent("structure")
		if _, err := e.svc.Spawn(context.Background(), tk.Orchestrator.ID, orchestration.SpawnInput{Repo: "structure", Instruction: text}); !errors.Is(err, domain.ErrValidation) {
			t.Fatalf("Spawn(%q): err = %v, want ErrValidation", text, err)
		}
		if err := e.svc.Message(context.Background(), tk.Agents[0].ID, agent.OrchestratorName(), text); !errors.Is(err, domain.ErrValidation) {
			t.Fatalf("Message(%q): err = %v, want ErrValidation", text, err)
		}
		if calls := e.log.Calls(); len(calls) != 0 {
			t.Fatalf("%q: calls = %+v", text, calls)
		}
	}
}

// ws_ls と昇格の引き継ぎが使う一覧の文。1 体 1 行で、エージェントがいなければそう書く。
func TestMembersText(t *testing.T) {
	br, zt, app := newAgent("br-cluster"), newAgent("zitadel-tf"), newAgent("app")
	app.Branch = branch.Name{}
	got := orchestration.MembersText([]orchestration.Member{
		{Agent: br, Status: agent.StatusWorking},
		{Agent: zt, Status: agent.StatusIdle},
		{Agent: app, Status: agent.StatusIdle},
	})
	want := "br-cluster: リポ " + fspathtest.Path("/ghq/github.com/kukv/br-cluster") + "、ブランチ fix-login、状態 working\n" +
		"zitadel-tf: リポ " + fspathtest.Path("/ghq/github.com/kukv/zitadel-tf") + "、ブランチ fix-login、状態 idle\n" +
		"app: リポ " + fspathtest.Path("/ghq/github.com/kukv/app") + "、ブランチなし、状態 idle"
	if got != want {
		t.Fatalf("text = %q, want %q", got, want)
	}

	for _, ms := range [][]orchestration.Member{nil, {}} {
		if got := orchestration.MembersText(ms); got != "エージェントはいません" {
			t.Fatalf("0 体: text = %q", got)
		}
	}
}
