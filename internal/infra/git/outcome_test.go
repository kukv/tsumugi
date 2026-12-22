package git

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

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
	commitFile(t, clone.String(), "a")
	commitFile(t, clone.String(), "b")
	got, err := New().CommitSubjects(context.Background(), clone, name(t, "fix"), name(t, "main"))
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, []string{"a", "b"}) {
		t.Fatalf("got %q", got)
	}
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
	if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "rejected") {
		t.Fatalf("got %v", err)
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
}
