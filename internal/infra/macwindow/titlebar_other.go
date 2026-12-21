//go:build !darwin || ios

package macwindow

import "unsafe"

// ClearFullscreenTitlebar は macOS 以外では何もしない。
func ClearFullscreenTitlebar(unsafe.Pointer) {}
