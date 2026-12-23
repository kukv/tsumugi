package session

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// Claude Code は古いセッションの記録を消す。消えたセッションは --resume で開けず、メッセージを読まずに終わるので、
// セッション ID を捨てて、それまでのやり取りの要約と、読まれなかったメッセージを新しいセッションに送る。

// recapText は新しいセッションの最初に渡す文。%s は timeline.Recap。
const recapText = "前の会話の記録が消えていたので、新しい会話で始め直しました。" +
	"下は、前の会話でのあなたのやり取りです（メッセージの本文だけ。調べた内容や道具の結果は入っていません）。" +
	"要ることは、今のファイルと git の状態を見て確かめてください。\n" +
	"\n" +
	"## これまでのやり取り\n" +
	"%s\n" +
	"\n" +
	"これには返事をせず、このあとに届くメッセージに答えてください。"

// submit は ev を p に送る。セッションが始まるまでは、読まれずに終わったときに送り直せるよう控えておく。
func (e *entry) submit(p Process, ev timeline.Event) error {
	// 送った直後に終わっても漏れないよう、送る前に控える
	e.mu.Lock()
	held := !e.started
	if held {
		e.unread = append(e.unread, ev)
	}
	e.mu.Unlock()
	err := p.SendUser(ev.Prompt())
	if err != nil && held {
		// 送れなかった分は、呼び出し側が溜めたままにするか、利用者が送り直す
		e.mu.Lock()
		if n := len(e.unread); n > 0 {
			e.unread = e.unread[:n-1]
		}
		e.mu.Unlock()
	}
	return err
}

// restartLost は、セッションの記録が消えていて終わったエージェントを、新しいセッションで始め直す。
// 閉じている途中、ターミナルで操作中、アプリの終了中なら起こさない(溜めた分は、次に起動したときに流れる)。
func (m *Manager) restartLost(ctx context.Context, id agent.ID, e *entry) {
	e.op.Lock()
	defer e.op.Unlock()
	// 閉じている途中のタスクには、消す記録を増やさない。閉じるのをやめたら、次に送ったときに始め直す
	if e.isRetired() {
		return
	}
	err := m.requeueLost(ctx, id, e)
	if err == nil && e.currentStatus().CanSend() && !m.isClosing() {
		_, err = m.startAndFlush(ctx, id, e)
	}
	if err == nil || errors.Is(err, domain.ErrNotFound) { // ErrNotFound は、そのあいだにタスクが閉じられたとき
		return
	}
	slog.Error("消えたセッションを始め直せません", "agent", id.String(), "err", err)
	ev := timeline.Event{Kind: timeline.KindError, At: m.d.Now(), Text: "新しい会話を始められませんでした。次に送ったときに、続きから届けます。"}
	if err := m.record(ctx, id, e, ev); err != nil {
		slog.Error("始め直せなかったことを保存できません", "agent", id.String(), "err", err)
	}
}

// requeueLost は、セッションの記録が消えていたなら、セッション ID を捨て、要約と読まれなかったメッセージを溜め置きの先頭に積む。
// 失敗したら、次に呼ばれたときにやり直す。op を持って呼ぶ。
func (m *Manager) requeueLost(ctx context.Context, id agent.ID, e *entry) error {
	e.mu.Lock()
	lost, unread := e.lost, slices.Clone(e.unread)
	e.mu.Unlock()
	if !lost {
		return nil
	}
	_, a, err := m.find(ctx, id)
	if err != nil {
		return err
	}
	evs, err := m.d.Timeline.List(ctx, id)
	if err != nil {
		return err
	}
	queued, err := m.d.Outbox.List(ctx, id)
	if err != nil {
		return err
	}
	// これから届ける分は、要約に入れない
	pending := slices.Concat(unread, queued)
	evs = slices.DeleteFunc(evs, func(ev timeline.Event) bool {
		return slices.ContainsFunc(pending, ev.SameMessage)
	})
	if err := m.updateAgent(ctx, id, func(a agent.Agent) agent.Agent { return a.WithSession(agent.SessionID{}) }); err != nil {
		return err
	}
	recap := timeline.Event{
		Kind: timeline.KindMessage, At: m.d.Now(), Role: timeline.RoleUser, From: timeline.FromApp,
		Text: fmt.Sprintf(recapText, timeline.Recap(evs, a.Name.String())),
	}
	if err := m.d.Outbox.Prepend(ctx, id, append([]timeline.Event{recap}, unread...)); err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.lost, e.unread = false, nil
	notice := timeline.Event{Kind: timeline.KindMessage, At: m.d.Now(), Role: timeline.RoleUser, From: timeline.FromAppToUser, Text: timeline.SessionRestarted}
	if err := m.recordLocked(ctx, id, notice); err != nil {
		slog.Error("始め直したことを保存できません", "agent", id.String(), "err", err)
	}
	return nil
}

func (m *Manager) isClosing() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closing
}
