package agent_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

func TestStatusNext(t *testing.T) {
	tests := []struct {
		name string
		from agent.Status
		kind timeline.Kind
		want agent.Status
	}{
		{"idle + message", agent.StatusIdle, timeline.KindMessage, agent.StatusWorking},
		{"starting + tool_use", agent.StatusStarting, timeline.KindToolUse, agent.StatusWorking},
		{"working + tool_result", agent.StatusWorking, timeline.KindToolResult, agent.StatusWorking},
		{"working + permission_request", agent.StatusWorking, timeline.KindPermission, agent.StatusWaiting},
		{"waiting + permission_resolved", agent.StatusWaiting, timeline.KindPermissionResolved, agent.StatusWorking},
		{"working + turn_end", agent.StatusWorking, timeline.KindTurnEnd, agent.StatusIdle},
		{"working + session", agent.StatusWorking, timeline.KindSession, agent.StatusWorking},
		{"starting + session", agent.StatusStarting, timeline.KindSession, agent.StatusStarting},
		{"working + error", agent.StatusWorking, timeline.KindError, agent.StatusWorking},
		{"stopped + message", agent.StatusStopped, timeline.KindMessage, agent.StatusStopped},
		{"terminal + turn_end", agent.StatusTerminal, timeline.KindTurnEnd, agent.StatusTerminal},
		{"terminal + permission_request", agent.StatusTerminal, timeline.KindPermission, agent.StatusTerminal},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.from.Next(tt.kind); got != tt.want {
				t.Errorf("%s.Next(%s) = %s, want %s", tt.from, tt.kind, got, tt.want)
			}
		})
	}
}
