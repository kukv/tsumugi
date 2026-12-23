// branch-spike の server は、ws_branch を本物の claude で確かめるための、画面の無い小さなアプリ。
// 本物の task.Service でソロのタスクを 1 つ作り、ws のソケットで待ち受け、エージェントの起動の指定を標準出力に 1 行の JSON で書く。
// 使い方と結果は docs/fixtures/branch-spike/README.md にある。
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/orchestration"
	"github.com/kukv/tsumugi/internal/app/session"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/desktop"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/infra/claude"
	"github.com/kukv/tsumugi/internal/infra/filestore"
	"github.com/kukv/tsumugi/internal/infra/git"
	"github.com/kukv/tsumugi/internal/infra/plugin"
	"github.com/kukv/tsumugi/internal/infra/workspacedir"
	"github.com/kukv/tsumugi/internal/wsapi"
)

// launch は run.py が claude を起動するときの指定。
type launch struct {
	Cwd  string   `json:"cwd"`
	Args []string `json:"args"`
	Env  []string `json:"env"`
}

func main() {
	if len(os.Args) != 5 {
		log.Fatal("usage: server <一時ディレクトリ> <tsumugi の実行ファイル> <リポのフルパス> <タスク名>")
	}
	if err := run(os.Args[1], os.Args[2], os.Args[3], os.Args[4]); err != nil {
		log.Fatal(err)
	}
}

// run は tmp/ghq/<リポ> を ghq の本体に見立ててタスクを作り、標準入力が閉じるまで ws のソケットで待ち受ける。
func run(tmp, bin, repoPath, taskName string) error {
	ctx := context.Background()
	root, err := fspath.NewAbs(tmp)
	if err != nil {
		return err
	}
	rp, err := repo.NewPath(repoPath)
	if err != nil {
		return err
	}
	wsName, err := workspace.NewName("spike")
	if err != nil {
		return err
	}
	name, err := task.NewName(taskName)
	if err != nil {
		return err
	}
	store, _, err := filestore.Open(root.Join("state"), fspath.Abs{})
	if err != nil {
		return err
	}
	pluginDir := root.Join("claude-plugin")
	if err := plugin.Install(pluginDir, root.Join("claude-plugin.manifest.json")); err != nil {
		return err
	}
	workspaces, ghqRoot := root.Join("workspaces"), root.Join("ghq")
	if err := store.Workspaces().Save(ctx, workspace.Open(wsName, workspaces.Join("spike"), []repo.Path{rp})); err != nil {
		return err
	}

	// claude は run.py が起動するので、CLI と Terminal は渡さない(エージェントはずっと「停止中」に見える)
	sessions := session.NewManager(session.Deps{
		Agents:    store.Tasks(),
		Timeline:  store.Timeline(),
		Outbox:    store.Outbox(),
		Publisher: app.Publishers{},
		Now:       time.Now,
	})
	tasks := apptask.NewService(apptask.Deps{
		Tasks:      store.Tasks(),
		Workspaces: store.Workspaces(),
		Git:        git.New(),
		Dirs:       workspacedir.Dirs{Root: workspaces, GhqRoot: ghqRoot},
		GhqRoot:    ghqRoot,
		Stopper:    sessions,
		Statuses:   sessions,
		Timeline:   store.Timeline(),
		Outbox:     store.Outbox(),
		Publisher:  app.Publishers{},
		NewTaskID:  task.NewID,
		NewAgentID: agent.NewID,
	})
	t, err := tasks.Create(ctx, apptask.CreateInput{Workspace: wsName, Name: name, Repos: []apptask.RepoChoice{{Repo: rp}}})
	if err != nil {
		return fmt.Errorf("タスクを作れません: %w", err)
	}

	socket := root.Join("ws.sock")
	server, err := wsapi.Listen(socket, orchestration.NewService(orchestration.Deps{
		Tasks:    store.Tasks(),
		Spawner:  tasks,
		Sessions: sessions,
		Timeline: store.Timeline(),
		Now:      time.Now,
	}))
	if err != nil {
		return err
	}
	go server.Serve()

	spec := desktop.Spec(t, t.Agents[0], pluginDir, socket, bin)
	if err := json.NewEncoder(os.Stdout).Encode(launch{Cwd: spec.Cwd.String(), Args: claude.Args(spec), Env: spec.Env}); err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, os.Stdin)
	return server.Close()
}
