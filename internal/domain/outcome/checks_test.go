package outcome_test

import (
	"slices"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/outcome"
)

func at(hour, minute int) time.Time { return time.Date(2026, 12, 23, hour, minute, 0, 0, time.UTC) }

func TestSummarize(t *testing.T) {
	check := func(name string, r outcome.Result, started time.Time) outcome.Check {
		return outcome.Check{Name: name, Result: r, StartedAt: started}
	}
	tests := []struct {
		name   string
		checks []outcome.Check
		want   outcome.CI
	}{
		{"チェックなし", nil, outcome.CINone},
		{"すべて成功", []outcome.Check{
			check("test", outcome.ResultSuccess, at(10, 0)),
			check("lint", outcome.ResultSuccess, at(10, 0)),
		}, outcome.CISuccess},
		{"1 つでも実行中", []outcome.Check{
			check("test", outcome.ResultSuccess, at(10, 0)),
			check("lint", outcome.ResultPending, at(10, 0)),
		}, outcome.CIPending},
		{"失敗は実行中より強い", []outcome.Check{
			check("test", outcome.ResultPending, at(10, 0)),
			check("lint", outcome.ResultFailure, at(10, 0)),
		}, outcome.CIFailure},
		{"再実行で直った失敗は残さない", []outcome.Check{
			check("test", outcome.ResultFailure, at(10, 0)),
			check("test", outcome.ResultSuccess, at(10, 5)),
		}, outcome.CISuccess},
		{"待ち行列の再実行は古い失敗より新しい", []outcome.Check{
			check("test", outcome.ResultFailure, at(10, 0)),
			check("test", outcome.ResultPending, time.Time{}),
		}, outcome.CIPending},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// 並びに依存しないことも確かめる。
			reversed := slices.Clone(tt.checks)
			slices.Reverse(reversed)
			for _, checks := range [][]outcome.Check{tt.checks, reversed} {
				if got := outcome.Summarize(checks); got != tt.want {
					t.Errorf("Summarize(%v) = %q, want %q", checks, got, tt.want)
				}
			}
		})
	}
}
