//go:build darwin && !ios

// Package macwindow は Wails が持っていない macOS の窓の見た目を整える。
package macwindow

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework AppKit
#import <AppKit/AppKit.h>

// Wails に信号ボタンの位置を決める設定が無いので、ボタンとその入れ物を直接動かす
static void placeTrafficLights(NSWindow *window, CGFloat left, CGFloat centerY) {
	// 全画面では信号ボタンは macOS が出す帯に載る。帯は標準の形のまま出すので触らない
	if (window.styleMask & NSWindowStyleMaskFullScreen) {
		return;
	}
	NSButton *close = [window standardWindowButton:NSWindowCloseButton];
	NSButton *mini = [window standardWindowButton:NSWindowMiniaturizeButton];
	NSButton *zoom = [window standardWindowButton:NSWindowZoomButton];
	NSView *container = close.superview.superview;
	if (container == nil) {
		return;
	}
	CGFloat step = NSMinX(mini.frame) - NSMinX(close.frame);
	// 入れ物からはみ出したボタンはクリックを受けないので、入れ物もボタンの中心が真ん中に来る高さに広げる
	CGFloat height = centerY * 2;
	NSRect frame = container.frame;
	frame.size.height = height;
	frame.origin.y = NSHeight(window.frame) - height;
	container.frame = frame;
	NSArray<NSButton *> *buttons = @[close, mini, zoom];
	for (NSUInteger i = 0; i < buttons.count; i++) {
		NSRect r = buttons[i].frame;
		r.origin.x = left + step * i;
		r.origin.y = (height - NSHeight(r)) / 2;
		buttons[i].frame = r;
	}
}

static void keepTrafficLights(void *ptr, double left, double centerY) {
	NSWindow *window = (__bridge NSWindow *)ptr;
	placeTrafficLights(window, left, centerY);
	// AppKit は窓の大きさなどが変わるたびに元の位置へ戻すので、そのつど置き直す
	for (NSNotificationName name in @[
		NSWindowDidResizeNotification, NSWindowDidExitFullScreenNotification,
		NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification
	]) {
		[NSNotificationCenter.defaultCenter addObserverForName:name object:window queue:nil usingBlock:^(NSNotification *n) {
			placeTrafficLights(n.object, left, centerY);
		}];
	}
}
*/
import "C"

import "unsafe"

// KeepTrafficLights は信号ボタンを左端 left、窓の上端から中心まで centerY の位置に置き続ける。
// メインスレッドで 1 度だけ呼ぶ(呼ぶたびに見張りが増える)。
func KeepTrafficLights(nsWindow unsafe.Pointer, left, centerY float64) {
	if nsWindow == nil {
		return
	}
	C.keepTrafficLights(nsWindow, C.double(left), C.double(centerY))
}
