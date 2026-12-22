//go:build darwin && !ios

// Package macwindow は Wails が持っていない macOS の窓の見た目を整える。
package macwindow

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework AppKit
#import <AppKit/AppKit.h>

// 帯の背景を描く部品(ぼかしの面、背景、飾り)を隠す。信号ボタンは残る
static void hideBackgrounds(NSView *view) {
	for (NSView *sub in view.subviews) {
		NSString *name = NSStringFromClass([sub class]);
		if ([sub isKindOfClass:[NSVisualEffectView class]] || [name isEqualToString:@"NSTitlebarBackgroundView"] ||
			[name containsString:@"Decoration"]) {
			sub.hidden = YES;
		}
		hideBackgrounds(sub);
	}
}

// 全画面では、信号ボタンは別の窓(NSToolbarFullScreenWindow)の帯に移り、帯は背景を描く。
// その窓と帯の背景を透明にする
static void clearFullscreenTitlebar(void *ptr) {
	NSWindow *window = (__bridge NSWindow *)ptr;
	NSWindow *bar = [window standardWindowButton:NSWindowCloseButton].window;
	if (bar == nil || bar == window) {
		return;
	}
	bar.opaque = NO;
	bar.backgroundColor = NSColor.clearColor;
	NSView *frame = bar.contentView.superview ?: bar.contentView;
	frame.wantsLayer = YES;
	frame.layer.backgroundColor = NSColor.clearColor.CGColor;
	hideBackgrounds(frame);
}
*/
import "C"

import "unsafe"

// ClearFullscreenTitlebar は、全画面で上に寄せたときに出る信号ボタンの帯を透明にする。
// 帯の下にある画面(サイドバーの上端)が透けて、信号ボタンがサイドバーの左上に収まる。
// macOS の内部の部品に手を入れるので、将来の macOS で効かなくなるおそれがある(そのときは帯が元の灰色に戻るだけ)。
// 全画面に入った後に、メインスレッドで呼ぶ。
func ClearFullscreenTitlebar(nsWindow unsafe.Pointer) {
	if nsWindow == nil {
		return
	}
	C.clearFullscreenTitlebar(nsWindow)
}
