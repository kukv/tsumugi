// Package reposcan は置き場所の下をたどってリポジトリを探す infra。
package reposcan

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

// maxDepth は置き場所から何階層下のフォルダまでをリポジトリとして見るか。
// ghq の <host>/<owner>/<name> が 3 階層なので、それより 1 つ深くまで見る。
const maxDepth = 4

// Scanner は置き場所の下の、`.git` がディレクトリのフォルダをリポジトリとして探す。
type Scanner struct{}

// Scan は roots の下のリポジトリを、roots の順、その中は相対パスの順に返す。
// skip(ワークスペースの置き場所)の下には入らない。Dir は実パスで、同じ実パスは 1 回だけ返す。
func (Scanner) Scan(ctx context.Context, roots []fspath.Abs, skip fspath.Abs) ([]repo.Candidate, error) {
	// まだ無いなどで解決できない skip は、そのまま比べる
	skipDir := skip.String()
	if resolved, err := filepath.EvalSymlinks(skipDir); err == nil {
		skipDir = resolved
	}
	found := []repo.Candidate{}
	seen := map[string]bool{}
	for _, root := range roots {
		_, err := walk(ctx, root, skipDir, func(path string) error {
			key := strings.ToLower(path)
			if seen[key] {
				return nil
			}
			seen[key] = true
			dir, err := fspath.NewAbs(path)
			if err != nil {
				return err
			}
			ok, err := hasOrigin(ctx, dir)
			// git が失敗で終わった(.git/config が壊れているなど)ものは、その 1 件だけ飛ばす
			var exit *exec.ExitError
			if errors.As(err, &exit) {
				slog.Warn("リポジトリを読めないため飛ばします", "dir", dir.String(), "error", err)
				return nil
			}
			if err != nil {
				return err
			}
			found = append(found, repo.Judge(dir, ok))
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return found, nil
}

// Count は置き場所のフォルダがあるかと、その下のリポジトリの数(選べないものも含む)を返す。
func (Scanner) Count(ctx context.Context, root fspath.Abs) (exists bool, repos int, err error) {
	exists, err = walk(ctx, root, "", func(string) error {
		repos++
		return nil
	})
	if err != nil {
		return exists, 0, err
	}
	return exists, repos, nil
}

// walk は root の下のリポジトリの実パスを、相対パスの順に visit に渡す。
// root のフォルダが無ければ何もせず exists を偽にする。
func walk(ctx context.Context, root fspath.Abs, skip string, visit func(path string) error) (exists bool, err error) {
	top, err := filepath.EvalSymlinks(root.String())
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("置き場所を読めません: %w", err)
	}
	info, err := os.Stat(top)
	if err != nil {
		return false, fmt.Errorf("置き場所を読めません: %w", err)
	}
	if !info.IsDir() {
		return false, nil
	}
	err = filepath.WalkDir(top, func(path string, d fs.DirEntry, err error) error {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ctxErr
		}
		if err != nil {
			// 途中の読めないフォルダ(権限が無いなど)は飛ばして、残りを探す
			if path != top {
				return nil
			}
			return fmt.Errorf("置き場所を読めません: %w", err)
		}
		if !d.IsDir() {
			return nil
		}
		depth := 0
		if path != top {
			if strings.HasPrefix(d.Name(), ".") || strings.EqualFold(path, skip) {
				return filepath.SkipDir
			}
			rel, err := filepath.Rel(top, path)
			if err != nil {
				return err
			}
			depth = strings.Count(rel, string(filepath.Separator)) + 1
		}
		if git, err := os.Stat(filepath.Join(path, ".git")); err == nil {
			// `.git` がファイルのフォルダ(worktree など)は出さない。どちらもそれ以上入らない
			if git.IsDir() {
				if err := visit(path); err != nil {
					return err
				}
			}
			return filepath.SkipDir
		}
		if depth == maxDepth {
			return filepath.SkipDir
		}
		return nil
	})
	return true, err
}

// hasOrigin は dir のリポジトリに origin の URL があるかを返す。
// --git-dir を指定して、.git が壊れていても親のリポジトリを探しに行かないようにする。
func hasOrigin(ctx context.Context, dir fspath.Abs) (bool, error) {
	cmd := exec.CommandContext(ctx, "git", "--git-dir", dir.Join(".git").String(), "config", "--get", "remote.origin.url") //nolint:gosec // 引数は固定のサブコマンドと値オブジェクト
	out, err := cmd.Output()
	if ctxErr := ctx.Err(); ctxErr != nil {
		return false, ctxErr
	}
	var exit *exec.ExitError
	switch {
	case errors.As(err, &exit) && exit.ExitCode() == 1: // 設定が無い
		return false, nil
	case err != nil:
		var stderr []byte
		if exit != nil {
			stderr = exit.Stderr
		}
		return false, fmt.Errorf("git --git-dir %s config --get remote.origin.url: %w: %s", dir.Join(".git"), err, strings.TrimSpace(string(stderr)))
	default:
		return strings.TrimSpace(string(out)) != "", nil
	}
}
