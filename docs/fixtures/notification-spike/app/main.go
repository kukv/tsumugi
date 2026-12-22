// notification-spike は、ad-hoc 署名の .app で macOS の通知と Dock のバッジが動くかを確かめる試作。
// 組み立て方と結果は docs/fixtures/notification-spike/README.md にある。
package main

import (
	"context"
	"log"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/dock"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

// clickTimeout は通知を出してからクリックを待つ上限。過ぎたら自分で終わる(許可を待つ上限は Wails の 3 分)。
const clickTimeout = 5 * time.Minute

func main() {
	log.SetFlags(log.Ltime | log.Lmicroseconds)
	notifier := notifications.New()
	badge := dock.New()
	clicked := make(chan struct{}, 1)
	notifier.OnNotificationResponse(func(r notifications.NotificationResult) {
		log.Printf("OnNotificationResponse id=%q action=%q data=%v err=%v", r.Response.ID, r.Response.ActionIdentifier, r.Response.UserInfo, r.Error)
		select {
		case clicked <- struct{}{}:
		default:
		}
	})
	app := application.New(application.Options{Name: "tsumugi-spike"})
	// 本体と同じく、Wails のサービスに登録せずに自分で起動する
	log.Printf("ServiceStartup err=%v", notifier.ServiceStartup(context.Background(), application.ServiceOptions{}))
	app.Event.OnApplicationEvent(events.Mac.ApplicationDidFinishLaunching, func(*application.ApplicationEvent) {
		// SetBadge はメインスレッドを待つので、別の goroutine から呼ぶ
		go func() {
			check(notifier, badge, clicked)
			app.Quit()
		}()
	})
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
	log.Print("終了")
}

func check(notifier *notifications.NotificationService, badge *dock.DockService, clicked <-chan struct{}) {
	log.Printf("SetBadge(2) err=%v", badge.SetBadge("2"))
	granted, err := notifier.CheckNotificationAuthorization()
	log.Printf("CheckNotificationAuthorization granted=%v err=%v", granted, err)
	granted, err = notifier.RequestNotificationAuthorization()
	log.Printf("RequestNotificationAuthorization granted=%v err=%v", granted, err)
	if !granted {
		return
	}
	err = notifier.SendNotification(notifications.NotificationOptions{
		ID:    "spike-1",
		Title: "tsumugi の試作",
		Body:  "この通知を押してください",
		Data:  map[string]any{"requestId": "r1"},
	})
	log.Printf("SendNotification err=%v", err)
	select {
	case <-clicked:
	case <-time.After(clickTimeout):
		log.Print("時間切れ: 通知は押されなかった")
	}
}
