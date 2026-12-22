//go:build darwin && !ios

package macwindow

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework AppKit -framework Carbon
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

extern void goTitlebarCovered(double height);

static __weak NSWindow *watchedWindow;

// 全画面で上に寄せて帯が出入りするのを知る公開の手段が無いので、公開されていないイベントを使う。
// kEventClassMenu の 2004 は、メニューバーが出ている割合(0〜1)を引数 rvlf で伝える。
// 将来の macOS で届かなくなったときは、画面が下がらず、帯が画面の上端に重なるだけになる
static const UInt32 menuBarRevealKind = 2004;

static OSStatus onMenuBarReveal(EventHandlerCallRef next, EventRef event, void *context) {
	NSWindow *window = watchedWindow;
	CGFloat fraction = 0;
	OSStatus got = GetEventParameter(event, 'rvlf', typeCGFloat, NULL, sizeof(fraction), NULL, &fraction);
	if (window != nil && got == noErr) {
		double covered = 0;
		// メニューバーは全画面でないときや、ほかの操作スペースにいるときも出入りする。そのときは何も隠れない
		if ((window.styleMask & NSWindowStyleMaskFullScreen) && window.onActiveSpace) {
			NSButton *close = [window standardWindowButton:NSWindowCloseButton];
			CGFloat bar = NSHeight(close.superview.frame);
			// 切り欠きのある画面ではメニューバーは窓の外に出るので、帯の分だけ隠れる
			CGFloat menu = window.screen.safeAreaInsets.top > 0 ? 0 : NSApp.mainMenu.menuBarHeight;
			covered = fraction * (bar + menu);
		}
		goTitlebarCovered(covered);
	}
	return CallNextEventHandler(next, event);
}

static OSStatus watchMenuBar(void *ptr) {
	watchedWindow = (__bridge NSWindow *)ptr;
	EventTypeSpec spec = {kEventClassMenu, menuBarRevealKind};
	return InstallEventHandler(GetApplicationEventTarget(), NewEventHandlerUPP(onMenuBarReveal), 1, &spec, NULL, NULL);
}
*/
import "C"

import (
	"fmt"
	"unsafe"
)

// C から呼び戻す先。窓は 1 つだけなので 1 つ持てば足りる
var onCovered func(height float64)

//export goTitlebarCovered
func goTitlebarCovered(height C.double) {
	if onCovered != nil {
		onCovered(float64(height))
	}
}

// WatchTitlebarCover は、全画面で macOS の帯が画面の上端を隠す高さが変わるたびに fn を呼ぶ。
// fn はメインスレッドで呼ばれる。WatchTitlebarCover もメインスレッドで 1 度だけ呼ぶ。
func WatchTitlebarCover(nsWindow unsafe.Pointer, fn func(height float64)) error {
	if nsWindow == nil {
		return nil
	}
	onCovered = fn
	if status := C.watchMenuBar(nsWindow); status != 0 {
		return fmt.Errorf("メニューバーの出入りを見張れません: %d", int(status))
	}
	return nil
}
