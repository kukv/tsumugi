package agent_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

func TestStatusNext(t *testing.T) {
	tests := []struct {
		name    string
		from    agent.Status
		kind    timeline.Kind
		pending bool
		want    agent.Status
	}{
		{"idle + message", agent.StatusIdle, timeline.KindMessage, false, agent.StatusWorking},
		{"starting + tool_use", agent.StatusStarting, timeline.KindToolUse, false, agent.StatusWorking},
		{"working + tool_result", agent.StatusWorking, timeline.KindToolResult, false, agent.StatusWorking},
		{"working + permission_request", agent.StatusWorking, timeline.KindPermission, false, agent.StatusWaiting},
		{"waiting + permission_resolved", agent.StatusWaiting, timeline.KindPermissionResolved, false, agent.StatusWorking},
		{"working + turn_end", agent.StatusWorking, timeline.KindTurnEnd, false, agent.StatusIdle},
		{"working + session", agent.StatusWorking, timeline.KindSession, false, agent.StatusWorking},
		{"starting + session", agent.StatusStarting, timeline.KindSession, false, agent.StatusStarting},
		{"working + error", agent.StatusWorking, timeline.KindError, false, agent.StatusWorking},
		{"stopped + message", agent.StatusStopped, timeline.KindMessage, false, agent.StatusStopped},
		{"terminal + turn_end", agent.StatusTerminal, timeline.KindTurnEnd, false, agent.StatusTerminal},
		{"terminal + permission_request", agent.StatusTerminal, timeline.KindPermission, false, agent.StatusTerminal},
		{"waiting + permission_resolved, ほかに待ちあり", agent.StatusWaiting, timeline.KindPermissionResolved, true, agent.StatusWaiting},
		{"waiting + tool_result, ほかに待ちあり", agent.StatusWaiting, timeline.KindToolResult, true, agent.StatusWaiting},
		{"waiting + turn_end, ほかに待ちあり", agent.StatusWaiting, timeline.KindTurnEnd, true, agent.StatusWaiting},
		{"stopped + message, ほかに待ちあり", agent.StatusStopped, timeline.KindMessage, true, agent.StatusStopped},
		{"terminal + permission_resolved, ほかに待ちあり", agent.StatusTerminal, timeline.KindPermissionResolved, true, agent.StatusTerminal},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.from.Next(tt.kind, tt.pending); got != tt.want {
				t.Errorf("%s.Next(%s, %v) = %s, want %s", tt.from, tt.kind, tt.pending, got, tt.want)
			}
		})
	}
}
