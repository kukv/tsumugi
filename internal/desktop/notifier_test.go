package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"sync"
	"testing"
	"testing/synctest"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/kukv/tsumugi/internal/app/attention"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// fakeCenter は Center のフェイク。呼び出しを「メソッド名」か「メソッド名 引数」で記録する。
// 設定(startupErr、blockSend、blockAuth)はテストの準備で入れるだけで、呼び出しと並べて書き換えない。
type fakeCenter struct {
	startupErr error
	blockSend  chan struct{} // あれば、SendNotification は記録したあと、閉じるまで戻らない
	blockAuth  chan struct{} // あれば、RequestNotificationAuthorization は記録したあと、閉じるまで戻らない

	mu      sync.Mutex
	calls   []string
	sent    []notifications.NotificationOptions
	respond func(notifications.NotificationResult)
}

func (c *fakeCenter) add(call string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.calls = append(c.calls, call)
}

func (c *fakeCenter) ServiceStartup(context.Context, application.ServiceOptions) error {
	c.add("ServiceStartup")
	return c.startupErr
}

// RequestNotificationAuthorization は、利用者があとで許可したときの macOS と同じく、いつも false を返す。
func (c *fakeCenter) RequestNotificationAuthorization() (bool, error) {
	c.add("RequestNotificationAuthorization")
	if c.blockAuth != nil {
		<-c.blockAuth
	}
	return false, nil
}

func (c *fakeCenter) OnNotificationResponse(callback func(notifications.NotificationResult)) {
	c.add("OnNotificationResponse")
	c.respond = callback
}

func (c *fakeCenter) SendNotification(o notifications.NotificationOptions) error {
	c.mu.Lock()
	c.calls = append(c.calls, "SendNotification "+o.ID)
	c.sent = append(c.sent, o)
	c.mu.Unlock()
	if c.blockSend != nil {
		<-c.blockSend
	}
	return nil
}

func (c *fakeCenter) RemoveDeliveredNotification(id string) error {
	c.add("RemoveDeliveredNotification " + id)
	return nil
}

func (c *fakeCenter) RemoveAllDeliveredNotifications() error {
	c.add("RemoveAllDeliveredNotifications")
	return nil
}

// wantCalls は動いている goroutine が止まるのを待ち、最初からの呼び出しの全部を確かめる。synctest の中で呼ぶ。
func (c *fakeCenter) wantCalls(t *testing.T, want ...string) {
	t.Helper()
	synctest.Wait()
	c.mu.Lock()
	defer c.mu.Unlock()
	if !slices.Equal(c.calls, want) {
		t.Fatalf("calls =\n%q\nwant\n%q", c.calls, want)
	}
}

const (
	noticeTaskID  = "0193f3a0-0000-7000-8000-000000000001"
	noticeAgentID = "0193f3a0-0000-7000-8000-000000000002"
	noticeID      = noticeAgentID + "/r1"
)

// startCalls は Start が center を呼ぶ順。残っている通知を消すのは、前の起動の確認にはもう答えられないため。
var startCalls = []string{"OnNotificationResponse", "ServiceStartup", "RemoveAllDeliveredNotifications", "RequestNotificationAuthorization"}

func notice() attention.Notice {
	return attention.Notice{
		Request: attention.Request{Task: must(task.ParseID(noticeTaskID)), Agent: must(agent.ParseID(noticeAgentID)), RequestID: "r1"},
		Title:   "fix-login / structure",
		Body:    "Bash の実行の許可を求めています",
	}
}

func ignoreOpen(attention.Request) {}

func TestNotifierSend(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := &fakeCenter{}
		n := NewNotifier(c, ignoreOpen)
		n.Start(t.Context())
		// 許可が false で返っても、利用者があとで許可することがあるので送る
		c.wantCalls(t, startCalls...)

		if err := n.Notify(notice()); err != nil {
			t.Fatal(err)
		}
		want := []notifications.NotificationOptions{{
			ID:       noticeID,
			Title:    "fix-login / structure",
			Body:     "Bash の実行の許可を求めています",
			ThreadID: noticeTaskID,
			Data:     map[string]any{"taskId": noticeTaskID, "agentId": noticeAgentID, "requestId": "r1"},
		}}
		if !reflect.DeepEqual(c.sent, want) {
			t.Fatalf("sent = %+v, want %+v", c.sent, want)
		}

		if err := n.Withdraw(notice().Request); err != nil {
			t.Fatal(err)
		}
		c.wantCalls(t, append(slices.Clone(startCalls), "SendNotification "+noticeID, "RemoveDeliveredNotification "+noticeID)...)
	})
}

// 許可の答えは利用者が押すまで返らないので、Start も Notify も待たない
func TestNotifierDoesNotWaitForAuthorization(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := &fakeCenter{blockAuth: make(chan struct{})}
		defer close(c.blockAuth)
		n := NewNotifier(c, ignoreOpen)
		n.Start(t.Context())
		c.wantCalls(t, startCalls...)
		if err := n.Notify(notice()); err != nil {
			t.Fatal(err)
		}
		c.wantCalls(t, append(slices.Clone(startCalls), "SendNotification "+noticeID)...)
	})
}

func TestNotifierOpen(t *testing.T) {
	// userInfo は送った Data が macOS を通って返る形(JSON を読み直した map)
	userInfo := func(t *testing.T) map[string]any {
		t.Helper()
		raw, err := json.Marshal(RequestData(notice().Request))
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	with := func(key string, value any) func(*notifications.NotificationResult) {
		return func(r *notifications.NotificationResult) { r.Response.UserInfo[key] = value }
	}
	tests := []struct {
		name   string
		change func(*notifications.NotificationResult)
		want   []attention.Request
	}{
		{"送った Data", func(*notifications.NotificationResult) {}, []attention.Request{notice().Request}},
		{"Data が無い", func(r *notifications.NotificationResult) { r.Response.UserInfo = nil }, nil},
		{"タスクの ID が壊れている", with("taskId", "x"), nil},
		{"エージェントの ID が壊れている", with("agentId", "x"), nil},
		{"エージェントの ID が文字列でない", with("agentId", 1.0), nil},
		{"確認の ID が文字列でない", with("requestId", 1.0), nil},
		{"確認の ID が空", with("requestId", ""), nil},
		{"Error つき", func(r *notifications.NotificationResult) { r.Error = errors.New("読めない") }, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				c := &fakeCenter{}
				var opened []attention.Request
				release := make(chan struct{})
				n := NewNotifier(c, func(r attention.Request) {
					<-release
					opened = append(opened, r)
				})
				n.Start(t.Context())

				res := notifications.NotificationResult{Response: notifications.NotificationResponse{UserInfo: userInfo(t)}}
				tt.change(&res)
				// onOpen はメインスレッドを待つ。同じ goroutine で呼んでいれば、ここで止まったままになり synctest が落とす
				c.respond(res)
				close(release)
				synctest.Wait()
				if !slices.Equal(opened, tt.want) {
					t.Fatalf("opened = %+v, want %+v", opened, tt.want)
				}
			})
		})
	}
}

// バンドル ID の無い実行ファイルでは、起動に失敗したあとで通知センターに触れると macOS がアプリを落とす
func TestNotifierUnavailable(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := &fakeCenter{startupErr: errors.New("バンドル ID がない")}
		n := NewNotifier(c, ignoreOpen)
		n.Start(t.Context())
		if err := n.Notify(notice()); err != nil {
			t.Errorf("Notify = %v, want nil", err)
		}
		if err := n.Withdraw(notice().Request); err != nil {
			t.Errorf("Withdraw = %v, want nil", err)
		}
		n.Close()
		c.wantCalls(t, "OnNotificationResponse", "ServiceStartup")
	})
}

// Close は送っている途中の Notify を待たず、残っている通知を消す。そのあとの Notify と Withdraw は何もしない
func TestNotifierClose(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := &fakeCenter{blockSend: make(chan struct{})}
		n := NewNotifier(c, ignoreOpen)
		n.Start(t.Context())
		synctest.Wait()
		go func() { _ = n.Notify(notice()) }()
		synctest.Wait()

		n.Close()
		close(c.blockSend)
		if err := n.Notify(notice()); err != nil {
			t.Errorf("Notify = %v, want nil", err)
		}
		if err := n.Withdraw(notice().Request); err != nil {
			t.Errorf("Withdraw = %v, want nil", err)
		}
		n.Close()
		c.wantCalls(t, append(slices.Clone(startCalls), "SendNotification "+noticeID, "RemoveAllDeliveredNotifications")...)
	})
}
