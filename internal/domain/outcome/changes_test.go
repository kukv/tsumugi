package outcome_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/outcome"
)

func TestChangesCanOpenPullRequest(t *testing.T) {
	if (outcome.Changes{Uncommitted: 2}).CanOpenPullRequest() {
		t.Error("未コミットの変更だけで PR を作れる")
	}
	if !(outcome.Changes{Commits: 1}).CanOpenPullRequest() {
		t.Error("進んだコミットがあるのに PR を作れない")
	}
}
