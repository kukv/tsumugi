//go:build !windows

package wsapi

import "os"

// restrictSocket はソケットを持ち主だけが読み書きできるようにする。
func restrictSocket(path string) error {
	return os.Chmod(path, 0o600)
}
