// Package plugin は同梱の Claude Code プラグインを Application Support に置く。
package plugin

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

const (
	filePerm = 0o600
	dirPerm  = 0o750
)

// all: を付けないと .claude-plugin/ が埋め込まれない。
//
//go:embed all:files
var embedded embed.FS

// binPlaceholder は同梱の JSON の中で、実行ファイルの絶対パスに置き換える印。JSON の文字列の中身として書く。
const binPlaceholder = "{{TSUMUGI_BIN}}"

// Install は同梱のプラグインを dst に置く。
// manifest は前回このアプリが書いた各ファイルの sha256 で、利用者が書き換えたファイルを上書きしないために使う。
// selfBin は tsumugi の実行ファイルの絶対パスで、フックと MCP サーバーがシェルを通さずに起動する。
func Install(dst, manifest fspath.Abs, selfBin string) error {
	files, err := fs.Sub(embedded, "files")
	if err != nil {
		return err
	}
	return install(files, dst, manifest, selfBin)
}

func install(fsys fs.FS, dst, manifest fspath.Abs, selfBin string) error {
	bin, err := jsonStringBody(selfBin)
	if err != nil {
		return err
	}
	prev, err := readManifest(manifest)
	if err != nil {
		return err
	}
	next := make(map[string]string, len(prev))
	for k, v := range prev {
		next[k] = v
	}

	err = fs.WalkDir(fsys, ".", func(name string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		body, err := fs.ReadFile(fsys, name)
		if err != nil {
			return err
		}
		// manifest の sha256 は置き換えたあとの中身で取る。実行ファイルの場所が変わったら、利用者の編集とみなさず書き直す
		if strings.HasSuffix(name, ".json") {
			body = []byte(strings.ReplaceAll(string(body), binPlaceholder, bin))
		}
		target := filepath.Join(dst.String(), filepath.FromSlash(name))
		write, record, err := decide(target, body, prev[name])
		if err != nil {
			return err
		}
		if write {
			if err := writeAtomic(target, body); err != nil {
				return err
			}
		}
		// 利用者が書き換えたファイルは前回の記録を残す
		if record {
			next[name] = sum(body)
		}
		return nil
	})
	if err != nil {
		return err
	}
	return writeManifest(manifest, next)
}

// jsonStringBody は s を JSON の文字列にしたときの、前後の " を除いた中身を返す。
// \ や " や日本語が入ったパスでも、置き換えたあとの JSON が壊れない。
func jsonStringBody(s string) (string, error) {
	b, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	return string(b[1 : len(b)-1]), nil
}

// decide は target に新しい中身を書くか（write）、manifest に新しい中身の sha256 を記録するか（record）を返す。
// 無ければ書く。すでに同じ中身なら書かずに記録する。前回書いた中身のままなら上書きする。それ以外は利用者の編集とみなして残す。
func decide(target string, body []byte, recorded string) (write, record bool, err error) {
	cur, err := os.ReadFile(target) //nolint:gosec // アプリが管理するディレクトリの中
	if errors.Is(err, fs.ErrNotExist) {
		return true, true, nil
	}
	if err != nil {
		return false, false, fmt.Errorf("プラグインのファイルを読めません: %w", err)
	}
	switch got := sum(cur); {
	case got == sum(body):
		return false, true, nil
	case recorded != "" && got == recorded:
		return true, true, nil
	default:
		return false, false, nil
	}
}

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func readManifest(manifest fspath.Abs) (map[string]string, error) {
	b, err := os.ReadFile(manifest.String())
	if errors.Is(err, fs.ErrNotExist) {
		return map[string]string{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("manifest を読めません: %w", err)
	}
	m := map[string]string{}
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("manifest が壊れています: %v", err)
	}
	return m, nil
}

func writeManifest(manifest fspath.Abs, m map[string]string) error {
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(manifest.String(), b)
}

// writeAtomic は一時ファイルに書いてから rename で置き換える。
func writeAtomic(target string, body []byte) error {
	if err := os.MkdirAll(filepath.Dir(target), dirPerm); err != nil {
		return fmt.Errorf("ディレクトリを作れません: %w", err)
	}
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, body, filePerm); err != nil {
		return fmt.Errorf("%s を書けません: %w", filepath.Base(target), err)
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("%s を置き換えられません: %w", filepath.Base(target), err)
	}
	return nil
}
