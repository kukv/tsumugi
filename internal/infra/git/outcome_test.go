package git

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
)

// newClonedBranch は origin/main から切った fix にいる clone を作る。
func newClonedBranch(t *testing.T) (origin, clone fspath.Abs) {
	t.Helper()
	origin, clone = newOriginAndClone(t)
	gitT(t, clone.String(), "switch", "-c", "fix")
	return origin, clone
}

// cloneOf は origin をもう 1 つ clone する(別の人の checkout に見立てる)。
func cloneOf(t *testing.T, origin fspath.Abs) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "other")
	gitT(t, origin.String(), "clone", origin.String(), dir)
	return dir
}

// signCommits は使い捨ての SSH 鍵で、dir のコミットに署名するようにする。
func signCommits(t *testing.T, dir string) {
	t.Helper()
	if _, err := exec.LookPath("ssh-keygen"); err != nil {
		t.Skip("ssh-keygen がない")
	}
	tmp := t.TempDir()
	key := filepath.Join(tmp, "key")
	if out, err := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "t@example.com", "-f", key).CombinedOutput(); err != nil { //nolint:gosec // テスト用の一時ディレクトリ
		t.Fatalf("ssh-keygen: %v\n%s", err, out)
	}
	pub, err := os.ReadFile(key + ".pub") //nolint:gosec // テスト用の一時ディレクトリ
	if err != nil {
		t.Fatal(err)
	}
	signers := filepath.Join(tmp, "allowed_signers")
	if err := os.WriteFile(signers, append([]byte("t@example.com "), pub...), 0o600); err != nil {
		t.Fatal(err)
	}
	gitT(t, dir, "config", "gpg.format", "ssh")
	gitT(t, dir, "config", "user.signingkey", key)
	gitT(t, dir, "config", "gpg.ssh.allowedSignersFile", signers)
	gitT(t, dir, "config", "commit.gpgsign", "true")
}

func changes(t *testing.T, worktree fspath.Abs) outcome.Changes {
	t.Helper()
	got, err := New().Changes(context.Background(), worktree, name(t, "fix"), name(t, "main"))
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestChanges(t *testing.T) {
	_, clone := newClonedBranch(t)
	if got := changes(t, clone); got != (outcome.Changes{}) {
		t.Fatalf("切った直後: %+v", got)
	}

	commitFile(t, clone.String(), "a")
	// 単数形だけの「1 file changed, 1 insertion(+)」
	if got, want := changes(t, clone), (outcome.Changes{Files: 1, Added: 1, Commits: 1}); got != want {
		t.Fatalf("1 つ目: got %+v want %+v", got, want)
	}

	commitFile(t, clone.String(), "b")
	if err := os.WriteFile(filepath.Join(clone.String(), "c"), []byte("c"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, want := changes(t, clone), (outcome.Changes{Files: 2, Added: 2, Commits: 2, Uncommitted: 1}); got != want {
		t.Fatalf("2 つ目と未コミット: got %+v want %+v", got, want)
	}

	gitT(t, clone.String(), "rm", "README")
	gitT(t, clone.String(), "commit", "-m", "rm")
	if got, want := changes(t, clone), (outcome.Changes{Files: 3, Added: 2, Deleted: 1, Commits: 3, Uncommitted: 1}); got != want {
		t.Fatalf("削除: got %+v want %+v", got, want)
	}
}

// 60 秒ごとに調べるので、index を書き直すと(index.lock を取ると)エージェントの git add や commit とぶつかる。
func TestChangesDoesNotWriteIndex(t *testing.T) {
	_, clone := newClonedBranch(t)
	index := filepath.Join(clone.String(), ".git", "index")
	before, err := os.ReadFile(index) //nolint:gosec // テスト用の一時ディレクトリ
	if err != nil {
		t.Fatal(err)
	}
	// 中身は同じまま更新時刻だけを変えると、普通の git status は index を書き直す
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(filepath.Join(clone.String(), "README"), old, old); err != nil {
		t.Fatal(err)
	}

	if got := changes(t, clone); got != (outcome.Changes{}) {
		t.Fatalf("got %+v", got)
	}
	after, err := os.ReadFile(index) //nolint:gosec // テスト用の一時ディレクトリ
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("index が書き直された")
	}
}

func TestChangesIgnoresNewerBase(t *testing.T) {
	origin, clone := newClonedBranch(t)
	commitFile(t, clone.String(), "a")
	before := changes(t, clone)

	other := cloneOf(t, origin)
	commitFile(t, other, "newer")
	gitT(t, other, "push", "origin", "main")
	gitT(t, clone.String(), "fetch", "origin")

	if got := changes(t, clone); got != before {
		t.Fatalf("got %+v want %+v", got, before)
	}
}

func TestCommitSubjects(t *testing.T) {
	_, clone := newClonedBranch(t)
	// 署名を表示する設定でも、件名だけを返す
	gitT(t, clone.String(), "config", "log.showSignature", "true")
	commitFile(t, clone.String(), "a")
	commitFile(t, clone.String(), "b")
	subjects := func(t *testing.T) []string {
		t.Helper()
		got, err := New().CommitSubjects(context.Background(), clone, name(t, "fix"), name(t, "main"))
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := subjects(t); !slices.Equal(got, []string{"a", "b"}) {
		t.Fatalf("got %q", got)
	}

	t.Run("署名つき", func(t *testing.T) {
		signCommits(t, clone.String())
		commitFile(t, clone.String(), "c")
		if got := subjects(t); !slices.Equal(got, []string{"a", "b", "c"}) {
			t.Fatalf("got %q", got)
		}
	})
}

func TestPush(t *testing.T) {
	origin, clone := newClonedBranch(t)
	commitFile(t, clone.String(), "a")
	gitT(t, clone.String(), "tag", "fix", "main") // 同名のタグがあってもブランチを送る
	for i := range 2 {
		if err := New().Push(context.Background(), clone, name(t, "fix")); err != nil {
			t.Fatalf("%d 回目: %v", i+1, err)
		}
	}
	got := gitT(t, origin.String(), "rev-parse", "refs/heads/fix")
	if want := gitT(t, clone.String(), "rev-parse", "refs/heads/fix"); got != want {
		t.Fatalf("origin の fix = %s, want %s", got, want)
	}
}

func TestPushRejected(t *testing.T) {
	origin, clone := newClonedBranch(t)
	commitFile(t, clone.String(), "mine")

	other := cloneOf(t, origin)
	gitT(t, other, "switch", "-c", "fix")
	commitFile(t, other, "theirs")
	gitT(t, other, "push", "origin", "fix")
	before := gitT(t, origin.String(), "rev-parse", "refs/heads/fix")

	err := New().Push(context.Background(), clone, name(t, "fix"))
	if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "push できませんでした: ") || !strings.Contains(err.Error(), "rejected") {
		t.Fatalf("got %v", err)
	}
	// 流したコマンド、worktree の場所、git の使い方の助言は出さない
	for _, noise := range []string{"git -C", clone.String(), "hint:"} {
		if strings.Contains(err.Error(), noise) {
			t.Errorf("%q が混ざっている: %v", noise, err)
		}
	}
	if got := gitT(t, origin.String(), "rev-parse", "refs/heads/fix"); got != before {
		t.Fatalf("origin の fix が変わった: %s -> %s", before, got)
	}
}

func TestPushCanceled(t *testing.T) {
	_, clone := newClonedBranch(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := New().Push(ctx, clone, name(t, "fix"))
	if !errors.Is(err, domain.ErrConflict) || !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
	if !strings.Contains(err.Error(), "push が時間切れか取り消しで止まりました") || strings.Contains(err.Error(), clone.String()) {
		t.Fatalf("got %v", err)
	}
}

// pre-push フックの linter は、理由を標準出力にだけ書くことが多い。
func TestPushShowsEndOfHookOutput(t *testing.T) {
	_, clone := newClonedBranch(t)
	commitFile(t, clone.String(), "a")
	hook := "#!/bin/sh\nfor i in $(seq 1 30); do echo \"lint $i.\"; done\nexit 1\n"
	if err := os.WriteFile(filepath.Join(clone.String(), ".git", "hooks", "pre-push"), []byte(hook), 0o755); err != nil { //nolint:gosec // フックは実行できないといけない
		t.Fatal(err)
	}
	var logged bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	err := New().Push(context.Background(), clone, name(t, "fix"))
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("got %v", err)
	}
	_, reason, ok := strings.Cut(err.Error(), "push できませんでした: ")
	if !ok || len(strings.Split(reason, "\n")) != 10 {
		t.Fatalf("理由が 10 行ではない: %v", err)
	}
	// フックの終わりの行と、git の失敗の行の両方が残る
	if !strings.HasPrefix(reason, "lint 22.\n") || !strings.Contains(reason, "lint 30.") || !strings.Contains(reason, "failed to push") {
		t.Fatalf("got %q", reason)
	}
	if !strings.Contains(logged.String(), "lint 1.") || !strings.Contains(logged.String(), "lint 30.") {
		t.Fatalf("ログに全文が無い: %s", logged.String())
	}
}

func TestPushSendsNoTags(t *testing.T) {
	origin, clone := newClonedBranch(t)
	gitT(t, clone.String(), "config", "push.followTags", "true")
	commitFile(t, clone.String(), "a")
	gitT(t, clone.String(), "tag", "-a", "-m", "手元のタグ", "local-tag")

	if err := New().Push(context.Background(), clone, name(t, "fix")); err != nil {
		t.Fatal(err)
	}
	if got := gitT(t, origin.String(), "tag", "--list"); got != "" {
		t.Fatalf("タグも送られた: %s", got)
	}
}
