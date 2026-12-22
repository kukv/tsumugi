//go:build !darwin || ios

package macwindow

import "unsafe"

// KeepTrafficLights は macOS 以外では何もしない。
func KeepTrafficLights(unsafe.Pointer, float64, float64) {}

// WatchTitlebarCover は macOS 以外では何もしない。
func WatchTitlebarCover(unsafe.Pointer, func(height float64)) error { return nil }
