package desktop

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/dock"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/kukv/tsumugi/internal/app/attention"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// Center は OS の通知(macOS は通知センター、Windows はトースト)。Wails の *notifications.NotificationService のうち、使うメソッドだけを並べる。
type Center interface {
	ServiceStartup(ctx context.Context, options application.ServiceOptions) error
	RequestNotificationAuthorization() (bool, error)
	OnNotificationResponse(callback func(result notifications.NotificationResult))
	SendNotification(options notifications.NotificationOptions) error
	RemoveDeliveredNotification(identifier string) error
	RemoveAllDeliveredNotifications() error
}

// Notifier は attention.Notifier の実装で、返事待ちを OS の通知(macOS は通知センター、Windows はトースト)で知らせる。
//
// Center は Wails のサービスに登録せず、Start で自分で起動する。
// 登録すると、通知を使えない環境(バンドル ID の無い実行ファイル)で、アプリごと起動に失敗するため。
type Notifier struct {
	center Center
	onOpen func(attention.Request)
	active atomic.Bool // Start が成功してから Close するまで true。それ以外では center を呼ばない
}

// NewNotifier は Notifier を作る。onOpen は通知が押されたときに、専用の goroutine で呼ぶ。
func NewNotifier(center Center, onOpen func(attention.Request)) *Notifier {
	return &Notifier{center: center, onOpen: onOpen}
}

// Start は通知を使えるようにする。使えなければログに残し、以後の Notify・Withdraw・Close は何もしない。
func (n *Notifier) Start(ctx context.Context) {
	n.center.OnNotificationResponse(n.respond)
	if err := n.center.ServiceStartup(ctx, application.ServiceOptions{}); err != nil {
		// このあと center に触れると、バンドル ID の無い実行ファイルでは macOS がアプリを落とす
		slog.Warn("通知を使えません。返事待ちは通知しません", "err", err)
		return
	}
	// 前の起動で残った通知の確認には、もう答えられない
	n.removeAll()
	n.active.Store(true)
	// 利用者が答えるまで返らないので待たない。
	// あとから許可されることがあるので、結果はログに残すだけで、許可されなくても通知は送る
	go func() {
		granted, err := n.center.RequestNotificationAuthorization()
		slog.Info("通知の許可を求めました", "granted", granted, "err", err)
	}()
}

// respond は通知が押されたときに、macOS の delegate の中で呼ばれる。
// onOpen はメインスレッドを待つので、別の goroutine で呼んで、すぐに戻る。
func (n *Notifier) respond(res notifications.NotificationResult) {
	if res.Error != nil {
		slog.Error("押された通知を受け取れません", "err", res.Error)
		return
	}
	r, err := parseRequestData(res.Response.UserInfo)
	if err != nil {
		slog.Error("押された通知の中身を読めません", "id", res.Response.ID, "err", err)
		return
	}
	go n.onOpen(r)
}

// Notify は通知を 1 件出す。macOS の返事を数秒待つことがある。
func (n *Notifier) Notify(notice attention.Notice) error {
	if !n.active.Load() {
		return nil
	}
	return n.center.SendNotification(notifications.NotificationOptions{
		ID:       notificationID(notice.Request),
		Title:    notice.Title,
		Body:     notice.Body,
		ThreadID: notice.Request.Task.String(),
		Data:     RequestData(notice.Request),
	})
}

func (n *Notifier) Withdraw(r attention.Request) error {
	if !n.active.Load() {
		return nil
	}
	return n.center.RemoveDeliveredNotification(notificationID(r))
}

// Close は残っている通知を全部消し、以後の Notify と Withdraw を何もしないようにする。
// 送っている途中の Notify は待たない(終了時にメインスレッドで呼ばれるため)。その通知が残っても、次の Start で消える。
func (n *Notifier) Close() {
	if n.active.Swap(false) {
		n.removeAll()
	}
}

func (n *Notifier) removeAll() {
	if err := n.center.RemoveAllDeliveredNotifications(); err != nil {
		slog.Error("残っている通知を消せません", "err", err)
	}
}

// notificationID は通知の ID。確認の ID はエージェントの中でしか一意でないので、エージェントの ID を付ける。
func notificationID(r attention.Request) string {
	return r.Agent.String() + "/" + r.RequestID
}

// RequestData は確認の指し方を画面向けの形にする。通知に持たせる Data と、"attention:open" の中身に使う。
func RequestData(r attention.Request) map[string]any {
	return map[string]any{"taskId": r.Task.String(), "agentId": r.Agent.String(), "requestId": r.RequestID}
}

// parseRequestData は RequestData の逆。
func parseRequestData(data map[string]any) (attention.Request, error) {
	// 無いか文字列でなければ空文字になり、下の検証で落ちる
	taskID, _ := data["taskId"].(string)
	agentID, _ := data["agentId"].(string)
	requestID, _ := data["requestId"].(string)
	t, err := task.ParseID(taskID)
	if err != nil {
		return attention.Request{}, err
	}
	a, err := agent.ParseID(agentID)
	if err != nil {
		return attention.Request{}, err
	}
	if requestID == "" {
		return attention.Request{}, errors.New("確認の ID がありません")
	}
	return attention.Request{Task: t, Agent: a, RequestID: requestID}, nil
}

// DockBadge は attention.Badge の実装で、Dock(Windows はタスクバー)のアイコンに件数を付ける。
// メインスレッドを待つので、メインスレッドからは呼ばない。
type DockBadge struct {
	dock *dock.DockService
}

func NewDockBadge() *DockBadge { return &DockBadge{dock: dock.New()} }

// Start はバッジを付けられるようにする(Windows ではタスクバーにつなぐ)。起動はメインスレッドで行う。
// 待たずに戻る。Run の前に呼ぶとメインスレッドがまだ無く、待つと進まないため(起動は Run が始まってから行われ、SetCount より先に済む)。
// 失敗してもログに残すだけにする(バッジが出ないだけ)。
func (b *DockBadge) Start(ctx context.Context) {
	application.InvokeAsync(func() {
		if err := b.dock.ServiceStartup(ctx, application.ServiceOptions{}); err != nil {
			slog.Warn("バッジを使えません。返事待ちの件数はアイコンに出しません", "err", err)
		}
	})
}

// SetCount は件数を付ける。0 なら消す。
func (b *DockBadge) SetCount(n int) error {
	if n == 0 {
		return b.dock.RemoveBadge()
	}
	return b.dock.SetBadge(strconv.Itoa(n))
}
