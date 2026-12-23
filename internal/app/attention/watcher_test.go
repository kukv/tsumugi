package attention_test

import (
	"errors"
	"fmt"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/attention"
	"github.com/kukv/tsumugi/internal/app/attention/attentiontest"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func newAgent(name string) agent.Agent {
	return agent.New(agent.NewID(), must(agent.NewName(name)), must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/"+name))),
		must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/kukv/"+name))), must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login/"+name))),
		must(branch.NewName("fix-login")), must(branch.NewName("main")))
}

func soloTask() task.Task {
	return task.Task{
		ID:     task.NewID(),
		Name:   must(task.NewName("fix-login")),
		Mode:   task.ModeSolo,
		Agents: []agent.Agent{newAgent("structure")},
	}
}

// teamTask はオーケストレーターと structure・zitadel-tf のエージェントがいるタスク。
func teamTask() task.Task {
	return task.Task{
		ID:           task.NewID(),
		Name:         must(task.NewName("fix-login")),
		Mode:         task.ModeOrchestrated,
		Orchestrator: agent.NewOrchestrator(agent.NewID(), must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login")))),
		Agents:       []agent.Agent{newAgent("structure"), newAgent("zitadel-tf")},
	}
}

type env struct {
	w        *attention.Watcher
	task     task.Task
	log      *attentiontest.Log
	notifier *attentiontest.Notifier
	badge    *attentiontest.Badge
	focused  bool // synctest.Wait で goroutine が止まっているあいだにだけ書き換える
}

// newEnv は synctest の中で呼ぶ。Start は呼ばない。終わるときに Close する。
func newEnv(t *testing.T, tk task.Task) *env {
	log := &attentiontest.Log{}
	e := &env{
		task:     tk,
		log:      log,
		notifier: &attentiontest.Notifier{Log: log},
		badge:    &attentiontest.Badge{Log: log},
	}
	e.w = attention.NewWatcher(attention.Deps{
		Tasks:    &tasktest.Repository{Items: []task.Task{tk}},
		Notifier: e.notifier,
		Badge:    e.badge,
		Focused:  func() bool { return e.focused },
	})
	t.Cleanup(e.w.Close)
	return e
}

func (e *env) ask(id agent.ID, requestID string) {
	e.w.Publish(app.AgentEventAppended{Agent: id, Event: timeline.Event{Kind: timeline.KindPermission, RequestID: requestID, ToolName: "Bash"}})
}

func (e *env) resolve(id agent.ID, requestID string) {
	e.w.Publish(app.AgentEventAppended{Agent: id, Event: timeline.Event{Kind: timeline.KindPermissionResolved, RequestID: requestID, Outcome: timeline.OutcomeAllow}})
}

func (e *env) request(id agent.ID, requestID string) attention.Request {
	return attention.Request{Task: e.task.ID, Agent: id, RequestID: requestID}
}

func (e *env) notify(id agent.ID, title, requestID string) attentiontest.Call {
	return attentiontest.Call{Method: "Notify", Notice: attention.Notice{
		Request: e.request(id, requestID), Title: title, Body: "Bash の実行の許可を求めています",
	}}
}

func (e *env) withdraw(id agent.ID, requestID string) attentiontest.Call {
	return attentiontest.Call{Method: "Withdraw", Request: e.request(id, requestID)}
}

func count(n int) attentiontest.Call {
	return attentiontest.Call{Method: "SetCount", Count: n}
}

// wantCalls は Watcher の goroutine がすることをし終えるのを待ち、最初からの呼び出しの全部を確かめる。
func (e *env) wantCalls(t *testing.T, want ...attentiontest.Call) {
	t.Helper()
	synctest.Wait()
	if got := e.log.Calls(); !slices.Equal(got, want) {
		t.Fatalf("calls =\n%+v\nwant\n%+v", got, want)
	}
}

const (
	structureTitle    = "fix-login / structure"
	zitadelTitle      = "fix-login / zitadel-tf"
	orchestratorTitle = "fix-login / オーケストレーター"
)

func TestNotifiesWaitingRequest(t *testing.T) {
	t.Run("ソロのエージェント", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			e := newEnv(t, soloTask())
			st := e.task.Agents[0].ID
			e.w.Start()
			e.ask(st, "r1")
			// 通知は時間がかかることがあるので、バッジが先
			e.wantCalls(t, count(1), e.notify(st, structureTitle, "r1"))
		})
	})
	t.Run("オーケストレーター", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			e := newEnv(t, teamTask())
			o := e.task.Orchestrator.ID
			e.w.Start()
			e.ask(o, "r1")
			e.wantCalls(t, count(1), e.notify(o, orchestratorTitle, "r1"))
		})
	})
	t.Run("表示名を付けたタスク", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			e := newEnv(t, soloTask().Rename(must(task.NewTitle("ログインの修正"))))
			st := e.task.Agents[0].ID
			e.w.Start()
			e.ask(st, "r1")
			e.wantCalls(t, count(1), e.notify(st, "ログインの修正 / structure", "r1"))
		})
	})
}

func TestNoNotificationForViewedConversation(t *testing.T) {
	tests := map[string]struct {
		viewOther bool
		focused   bool
		notified  bool
	}{
		"見ている会話で窓が前面":   {focused: true, notified: false},
		"見ている会話で窓が後ろ":   {focused: false, notified: true},
		"別の会話を見ていて窓が前面": {viewOther: true, focused: true, notified: true},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				e := newEnv(t, teamTask())
				st, other := e.task.Agents[0].ID, e.task.Agents[1].ID
				e.focused = tt.focused
				// 見ているかは、届いたときではなく goroutine が扱うときに決める
				e.ask(st, "r1")
				if tt.viewOther {
					e.w.SetViewing(other, true)
				} else {
					e.w.SetViewing(st, true)
				}
				e.w.Start()
				want := []attentiontest.Call{count(1)}
				if tt.notified {
					want = append(want, e.notify(st, structureTitle, "r1"))
				}
				e.wantCalls(t, want...)
			})
		})
	}

	t.Run("見ていて出さなかった確認は、会話を離れても出さない", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			e := newEnv(t, teamTask())
			st := e.task.Agents[0].ID
			e.focused = true
			e.w.SetViewing(st, true)
			e.w.Start()
			e.ask(st, "r1")
			e.wantCalls(t, count(1))

			e.w.SetViewing(st, false)
			e.ask(st, "r2")
			e.wantCalls(t, count(1), count(2), e.notify(st, structureTitle, "r2"))

			// 出していない通知は消さない
			e.resolve(st, "r1")
			e.wantCalls(t, count(1), count(2), e.notify(st, structureTitle, "r2"), count(1))
		})
	})
}

func TestBadgeCountsRequests(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := newEnv(t, teamTask())
		st, zi := e.task.Agents[0].ID, e.task.Agents[1].ID
		e.ask(st, "r1")
		e.ask(st, "r2")
		e.ask(zi, "r3")
		e.w.Start()
		want := []attentiontest.Call{
			count(3), e.notify(st, structureTitle, "r1"), e.notify(st, structureTitle, "r2"), e.notify(zi, zitadelTitle, "r3"),
		}
		e.wantCalls(t, want...)

		// 別のエージェントの同じ ID では外れない
		e.resolve(zi, "r1")
		e.wantCalls(t, want...)

		e.resolve(st, "r1")
		want = append(want, count(2), e.withdraw(st, "r1"))
		e.wantCalls(t, want...)

		e.resolve(st, "r2")
		want = append(want, count(1), e.withdraw(st, "r2"))
		e.wantCalls(t, want...)

		e.resolve(zi, "r3")
		want = append(want, count(0), e.withdraw(zi, "r3"))
		e.wantCalls(t, want...)
	})
}

func TestResolvedBeforeNotify(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := newEnv(t, soloTask())
		st := e.task.Agents[0].ID
		e.ask(st, "r1")
		e.resolve(st, "r1")
		e.w.Start()
		e.wantCalls(t)
	})
}

// 通知を出している途中で片づいた確認は、出し終わったら消す。まだ出していなかった確認は、もう出さない。
func TestResolvedDuringNotify(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := newEnv(t, teamTask())
		e.notifier.Block = make(chan struct{})
		st, zi := e.task.Agents[0].ID, e.task.Agents[1].ID
		e.ask(st, "r1")
		e.ask(st, "r2")
		e.ask(zi, "r3")
		e.w.Start()
		e.wantCalls(t, count(3), e.notify(st, structureTitle, "r1"))

		e.resolve(st, "r1")
		e.resolve(st, "r2")
		close(e.notifier.Block)
		e.wantCalls(t, count(3), e.notify(st, structureTitle, "r1"),
			count(1), e.withdraw(st, "r1"), e.notify(zi, zitadelTitle, "r3"))
	})
}

func TestStoppedAgentDropsRequests(t *testing.T) {
	for _, status := range []agent.Status{agent.StatusStopped, agent.StatusTerminal} {
		t.Run(string(status), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				e := newEnv(t, teamTask())
				st, zi := e.task.Agents[0].ID, e.task.Agents[1].ID
				e.ask(st, "r1")
				e.ask(zi, "r2")
				e.ask(st, "r3")
				e.w.Start()
				want := []attentiontest.Call{
					count(3), e.notify(st, structureTitle, "r1"), e.notify(zi, zitadelTitle, "r2"), e.notify(st, structureTitle, "r3"),
				}
				e.wantCalls(t, want...)

				// 動いているあいだの状態の変化では外さない
				e.w.Publish(app.AgentStatusChanged{Agent: st, Status: agent.StatusWaiting})
				e.wantCalls(t, want...)

				e.w.Publish(app.AgentStatusChanged{Agent: st, Status: status})
				want = append(want, count(1), e.withdraw(st, "r1"), e.withdraw(st, "r3"))
				e.wantCalls(t, want...)
			})
		})
	}
}

func TestNotifyFailureKeepsBadge(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := newEnv(t, soloTask())
		e.notifier.Err = errors.New("通知を出せません")
		st := e.task.Agents[0].ID
		e.w.Start()
		e.ask(st, "r1")
		e.wantCalls(t, count(1), e.notify(st, structureTitle, "r1"))

		e.ask(st, "r2")
		want := []attentiontest.Call{
			count(1), e.notify(st, structureTitle, "r1"), count(2), e.notify(st, structureTitle, "r2"),
		}
		e.wantCalls(t, want...)

		// エラーでも通知は出ていることがあるので、片づいたら消す
		e.resolve(st, "r1")
		want = append(want, count(1), e.withdraw(st, "r1"))
		e.wantCalls(t, want...)
	})
}

// タスクを引けない確認(閉じた直後など)は、件数に数えるだけで通知しない。あとからの確認は止めない。
func TestUnknownAgentIsNotNotified(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := newEnv(t, soloTask())
		st, gone := e.task.Agents[0].ID, agent.NewID()
		e.w.Start()
		e.ask(gone, "r1")
		e.wantCalls(t, count(1))

		e.ask(st, "r2")
		e.wantCalls(t, count(1), count(2), e.notify(st, structureTitle, "r2"))

		e.resolve(gone, "r1")
		e.wantCalls(t, count(1), count(2), e.notify(st, structureTitle, "r2"), count(1))
	})
}

// synctest の時計は全部の goroutine が待っているときだけ進むので、経った時間は待った時間そのもの。
func TestPublishDoesNotBlock(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := newEnv(t, soloTask())
		e.badge.Block = make(chan struct{})
		st := e.task.Agents[0].ID
		e.w.Start()
		e.ask(st, "r0")
		e.wantCalls(t, count(1)) // SetCount の中で止まっている

		start := time.Now()
		for i := range 2000 {
			e.ask(st, fmt.Sprintf("r%d", i+1))
		}
		e.w.SetViewing(st, true)
		if d := time.Since(start); d > 0 {
			t.Fatalf("Publish と SetViewing が %v 待った", d)
		}
		e.w.Close()
		if d := time.Since(start); d > 1500*time.Millisecond {
			t.Fatalf("Close が %v 待った", d)
		}

		// 待ちきれずに終えたあとで SetCount が戻っても、もう通知は出さない(終了時に消した通知が、また出てしまうため)
		close(e.badge.Block)
		e.wantCalls(t, count(1))
	})
}

func TestCloseWithoutStart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := newEnv(t, soloTask())
		start := time.Now()
		e.w.Close()
		e.w.Close()
		if d := time.Since(start); d > 0 {
			t.Fatalf("Close が %v 待った", d)
		}
		// 閉じたあとの Start では動き出さない
		e.ask(e.task.Agents[0].ID, "r1")
		e.w.Start()
		e.wantCalls(t)
	})
}
