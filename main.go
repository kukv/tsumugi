// tsumugi は、複数リポのタスクを、リポごとの Claude Code のエージェントで進めるデスクトップアプリ(macOS と Windows)。
package main

import (
	"context"
	"embed"
	"io"
	"log/slog"
	"os"
	"runtime/debug"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/attention"
	"github.com/kukv/tsumugi/internal/app/orchestration"
	appoutcome "github.com/kukv/tsumugi/internal/app/outcome"
	"github.com/kukv/tsumugi/internal/app/session"
	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/config"
	"github.com/kukv/tsumugi/internal/desktop"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/hook"
	"github.com/kukv/tsumugi/internal/infra/claude"
	"github.com/kukv/tsumugi/internal/infra/filestore"
	"github.com/kukv/tsumugi/internal/infra/ghq"
	"github.com/kukv/tsumugi/internal/infra/git"
	"github.com/kukv/tsumugi/internal/infra/github"
	"github.com/kukv/tsumugi/internal/infra/logfile"
	"github.com/kukv/tsumugi/internal/infra/macwindow"
	"github.com/kukv/tsumugi/internal/infra/plugin"
	"github.com/kukv/tsumugi/internal/infra/reposcan"
	"github.com/kukv/tsumugi/internal/infra/shellenv"
	"github.com/kukv/tsumugi/internal/infra/terminal"
	"github.com/kukv/tsumugi/internal/infra/workspacedir"
	"github.com/kukv/tsumugi/internal/mcp"
	"github.com/kukv/tsumugi/internal/wsapi"
)

// 実装が app の interface を満たすことを確かめる(infra/filestore の分は実装の隣にもある)。
var (
	_ apptask.Git                = (*git.Git)(nil)
	_ apptask.Dirs               = workspacedir.Dirs{}
	_ appworkspace.Dirs          = workspacedir.Dirs{}
	_ appsettings.Dirs           = workspacedir.Dirs{}
	_ appworkspace.RepoScanner   = reposcan.Scanner{}
	_ appworkspace.Repository    = (*filestore.WorkspaceRepository)(nil)
	_ apptask.Repository         = (*filestore.TaskRepository)(nil)
	_ apptask.WorkspaceFinder    = (*filestore.WorkspaceRepository)(nil)
	_ appsettings.Repository     = (*filestore.SettingsRepository)(nil)
	_ session.TimelineRepository = (*filestore.TimelineRepository)(nil)
	_ apptask.TimelineDeleter    = (*filestore.TimelineRepository)(nil)
	_ apptask.OutboxDeleter      = (*filestore.OutboxRepository)(nil)
	_ session.Outbox             = (*filestore.OutboxRepository)(nil)
	_ session.AgentStore         = (*filestore.TaskRepository)(nil)
	_ apptask.Stopper            = (*session.Manager)(nil)
	_ apptask.StatusReader       = (*session.Manager)(nil)
	_ session.Adapter            = (*claude.Adapter)(nil)
	_ session.Terminal           = terminal.CommandTerminal{}
	_ app.Publisher              = (*desktop.Publisher)(nil)
	_ app.Publisher              = (*attention.Watcher)(nil)
	_ attention.Tasks            = (*filestore.TaskRepository)(nil)
	_ attention.Notifier         = (*desktop.Notifier)(nil)
	_ attention.Badge            = (*desktop.DockBadge)(nil)
	_ orchestration.Tasks        = (*filestore.TaskRepository)(nil)
	_ orchestration.Spawner      = (*apptask.Service)(nil)
	_ orchestration.Sessions     = (*session.Manager)(nil)
	_ orchestration.Timeline     = (*filestore.TimelineRepository)(nil)
	_ appoutcome.Tasks           = (*filestore.TaskRepository)(nil)
	_ appoutcome.Git             = (*git.Git)(nil)
	_ appoutcome.GitHub          = (*github.GitHub)(nil)
	_ wsapi.Handler              = (*orchestration.Service)(nil)
)

const (
	description = "複数リポジトリのタスクを、リポジトリごとの Claude Code のエージェントで進めるアプリ"
	// claudeBin は PATH から探す claude CLI。起動時にログインシェルの PATH を取り込んでから使う。
	claudeBin = "claude"
	// versionTimeout は `claude --version` を待つ上限。
	versionTimeout = 10 * time.Second
	// probeTimeout は、使えるコマンドの一覧を取るために起動した claude を待つ上限。
	probeTimeout = 30 * time.Second
)

// frontend/dist の画面をバイナリに埋め込む。
//
//go:embed all:frontend/dist
var assets embed.FS

func main() {
	// `tsumugi hook` は Claude Code の PreToolUse フック。ウィンドウを開かないよう Wails の初期化より前に処理する。
	if len(os.Args) > 1 && os.Args[1] == "hook" {
		os.Exit(hook.Run(os.Stdin, os.Stdout, os.Getenv))
	}
	// `tsumugi mcp` は同梱プラグインの MCP サーバー ws。stdout は MCP の通信路なので、これも Wails の初期化より前に処理する。
	if len(os.Args) > 1 && os.Args[1] == "mcp" {
		os.Exit(mcp.Run(context.Background(), os.Stdin, os.Stdout, os.Getenv))
	}
	if err := run(); err != nil {
		slog.Error("アプリを動かせません", "err", err)
		os.Exit(1)
	}
}

// run は各層を手で組み立て、Wails のアプリを動かす。終了するまで戻らない。
func run() error {
	ctx := context.Background()
	// 起動を止めない問題は warnings に集めて画面の帯に出す(Finder から開いた .app は、起動に失敗すると画面に何も出さずに終わるため)
	var warnings []string
	// このあとの問題をどれも残せるよう、いちばん先に始める
	if err := startLog(); err != nil {
		warnings = append(warnings, "ログをファイルに残せません: "+err.Error())
	}
	// Finder や Dock から開いた .app でも git、ghq、claude が見つかるよう、最初に取り込む
	shellenv.Import(ctx)

	support, err := config.AppSupportDir()
	if err != nil {
		return err
	}
	// 前の版の state.json の移行と、置き場所の候補に使う。移行があるので store を開くより先に調べる。ghq が無ければゼロ値のままにする。
	ghqRoot, _ := ghq.Ghq{}.Root(ctx)
	store, warning, err := filestore.Open(support, ghqRoot)
	if err != nil {
		return err
	}
	if warning != "" {
		warnings = append(warnings, warning)
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	pluginDir := support.Join("claude-plugin")
	socket := support.Join("ws.sock")

	dirs := workspacedir.Dirs{}
	settingsService := appsettings.NewService(store.Settings(), dirs, terminal.DefaultCommand())
	// Manager は application.New より前に作るので、Emit のたびに Wails のアプリを引く
	// application.New より前に届いたイベントは、送り先の画面がまだ無いので捨てる(nil の App を引いて落ちないように)
	publisher := desktop.NewPublisher(func(name string, data any) {
		wails := application.Get()
		if wails == nil {
			slog.Warn("画面ができる前のイベントを捨てます", "name", name)
			return
		}
		wails.Event.Emit(name, data)
	})
	// 窓は application.New のあとで作る。notifier と watcher は、窓を作ってから Start するまで window を読まない
	var window *application.WebviewWindow
	notifier := desktop.NewNotifier(notifications.New(), func(r attention.Request) {
		window.UnMinimise()
		window.Show()
		window.Focus()
		application.Get().Event.Emit("attention:open", desktop.RequestData(r))
	})
	badge := desktop.NewDockBadge()
	watcher := attention.NewWatcher(attention.Deps{
		Tasks:    store.Tasks(),
		Notifier: notifier,
		Badge:    badge,
		Focused:  func() bool { return window.IsFocused() },
	})
	sessions := session.NewManager(session.Deps{
		CLI:       &claude.Adapter{Bin: claudeBin},
		Agents:    store.Tasks(),
		Timeline:  store.Timeline(),
		Outbox:    store.Outbox(),
		Publisher: app.Publishers{publisher, watcher},
		Commands:  store.Commands(),
		Terminal: terminal.CommandTerminal{
			ScriptDir: support.Join("run"),
			Command: func(ctx context.Context) (settings.TerminalCommand, error) {
				st, err := settingsService.Get(ctx)
				if err != nil {
					return settings.TerminalCommand{}, err
				}
				return st.Terminal, nil
			},
		},
		Spec: func(t task.Task, a agent.Agent) session.StartOptions {
			return desktop.Spec(t, a, pluginDir, socket, self)
		},
		Now: time.Now,
	})
	// 前の起動でターミナルに開いたままのエージェントに、アプリからも送ってしまわないよう、最初に戻す
	if ts, err := store.Tasks().List(ctx); err != nil {
		warnings = append(warnings, "ターミナルで開いたままのエージェントを確かめられません: "+err.Error())
	} else {
		sessions.Restore(ts)
	}
	workspaceService := appworkspace.NewService(store.Workspaces(), dirs, reposcan.Scanner{}, store.Settings(), store.Tasks())
	taskService := apptask.NewService(apptask.Deps{
		Tasks:      store.Tasks(),
		Workspaces: store.Workspaces(),
		Git:        git.New(),
		Dirs:       dirs,
		Stopper:    sessions,
		Statuses:   sessions,
		Timeline:   store.Timeline(),
		Outbox:     store.Outbox(),
		Publisher:  publisher,
		NewTaskID:  task.NewID,
		NewAgentID: agent.NewID,
	})

	orchestrationService := orchestration.NewService(orchestration.Deps{
		Tasks:    store.Tasks(),
		Spawner:  taskService,
		Sessions: sessions,
		Timeline: store.Timeline(),
		Now:      time.Now,
	})
	// ws のソケットで待ち受けられなくても起動は止めない(エージェントの ws_* がこのアプリに届かないだけ)。
	// 警告を帯に出すため待ち受けはここで始め、要求を受けるのは application.New のあとにする
	var socketCloser io.Closer = nopCloser{}
	server, err := wsapi.Listen(socket, orchestrationService)
	if err != nil {
		warnings = append(warnings, "エージェントどうしのやり取り(ws)のソケットで待ち受けられません。オーケストレーターとエージェントが連絡できません: "+err.Error())
	} else {
		socketCloser = server
	}

	// 置き場所が決まる前は、ImportOnce は何もせず、決まったあとの呼び出しで取り込む
	if err := workspaceService.ImportOnce(ctx); err != nil {
		warnings = append(warnings, "既存のワークスペースを取り込めませんでした。次の起動でもう一度試します: "+err.Error())
	}
	warnings = startupWarnings(ctx, warnings, pluginDir, support.Join("claude-plugin.manifest.json"), self)
	// エージェントを一度も動かしていなくても「/」の候補を出せるよう、プラグインを置いたあとで一覧を取っておく
	go refreshCommands(ctx, support, pluginDir, store.Commands())

	svc := desktop.NewService(desktop.Deps{
		Workspaces:    workspaceService,
		Tasks:         taskService,
		Sessions:      sessions,
		Orchestration: orchestrationService,
		Outcomes:      appoutcome.NewService(appoutcome.Deps{Tasks: store.Tasks(), Git: git.New(), GitHub: github.New()}),
		Settings:      settingsService,
		Attention:     watcher,
		Socket:        socketCloser,
		Warnings:      warnings,

		CountRepos:        reposcan.Scanner{}.Count,
		SuggestedRepoRoot: ghqRoot,
	})
	wailsApp := application.New(application.Options{
		Name:        "tsumugi",
		Description: description,
		Services: []application.Service{
			application.NewServiceWithOptions(svc, application.ServiceOptions{MarshalError: desktop.ErrorMarshaler(settingsService)}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		// Wails は配布用のビルドで自分のログを捨てるので、警告とエラー(公開メソッドの panic など)はこちらで残す
		WarningHandler: func(msg string) { slog.Warn("Wails の警告", "msg", msg) },
		ErrorHandler:   func(err error) { slog.Error("Wails のエラー", "err", err) },
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		// サービスの ServiceShutdown(ソケットを閉じ、エージェントを全部止める。そのあいだも発行する)が終わってから止める
		// watcher を先に止めるのは、notifier が通知を全部消したあとで、また出さないため
		PostShutdown: func() {
			watcher.Close()
			notifier.Close()
			publisher.Close()
		},
	})

	window = wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:  "tsumugi",
		Width:  1280,
		Height: 800,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 50, // 画面の上端のこの高さをつかんで窓を動かせる
			// 配色は暗い 1 種類だけなので、半透明の地や macOS の帯も OS の設定に関わらず暗くする
			Appearance: application.NSAppearanceNameDarkAqua,
			Backdrop:   application.MacBackdropTranslucent,
			// ツールバーを付けない。付けると、全画面で上に寄せたときに出る信号ボタンの帯がツールバーの高さまで太くなる
			TitleBar: application.MacTitleBarHidden,
		},
		BackgroundColour: application.NewRGB(6, 7, 15),
		URL:              "/",
	})
	// 窓の実体(NativeWindow)ができてから手を入れる。どちらも見張りを足すので 1 度だけ呼ぶ
	var adjustOnce sync.Once
	window.OnWindowEvent(events.Mac.WindowDidBecomeKey, func(*application.WindowEvent) {
		adjustOnce.Do(func() {
			application.InvokeSync(func() {
				// 信号ボタンを、画面の上端のボタンの列(中心が上端から 28px)に揃える
				macwindow.KeepTrafficLights(window.NativeWindow(), 20, 28)
				// 全画面で macOS の帯が出ているあいだは、隠れる高さを画面に知らせて下げてもらう
				if err := macwindow.WatchTitlebarCover(window.NativeWindow(), func(height float64) {
					wailsApp.Event.Emit("window:covered", height)
				}); err != nil {
					slog.Warn("全画面の帯を見張れません", "error", err)
				}
			})
		})
	})

	notifier.Start(ctx)
	badge.Start(ctx)
	watcher.Start()

	// ws_msg の配達は画面へのイベントを発行するので、Wails のアプリができてから要求を受ける
	if server != nil {
		go server.Serve()
	}
	return wailsApp.Run()
}

// startLog はログと、落ちたときの panic の記録を、標準エラーに加えてファイルにも出す。
// Finder や Dock から開いた .app の標準エラーはどこにも残らないため。ファイルは終了まで閉じない。
func startLog() error {
	dir, err := config.LogDir()
	if err != nil {
		return err
	}
	f, err := logfile.Open(dir)
	if err != nil {
		return err
	}
	// 標準エラーに書けなくてもファイルには残るよう、ファイルを先にする
	slog.SetDefault(slog.New(slog.NewTextHandler(io.MultiWriter(f, os.Stderr), nil)))
	slog.Info("起動しました", "pid", os.Getpid())
	return debug.SetCrashOutput(f, debug.CrashOptions{})
}

// startupWarnings は起動を止めない問題を warnings に足して返す。画面の帯に出す。
func startupWarnings(ctx context.Context, warnings []string, pluginDir, manifest fspath.Abs, self string) []string {
	if err := plugin.Install(pluginDir, manifest, self); err != nil {
		warnings = append(warnings, "同梱プラグインを設置できませんでした。エージェントの縛りが効かない可能性があります: "+err.Error())
	}
	vctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()
	_, warning, err := claude.CheckVersion(vctx, claudeBin)
	switch {
	case err != nil:
		warnings = append(warnings, "Claude Code（claude）を実行できませんでした。インストールされていて PATH が通っているかを確かめてください: "+err.Error())
	case warning != "":
		warnings = append(warnings, warning)
	}
	for _, w := range warnings {
		slog.Warn(w)
	}
	return warnings
}

// refreshCommands は claude を一覧を取るためだけに起動し、取れた一覧を最後の一覧として残す。
// 取れなくても起動は止めない(候補は、エージェントが動いたときに届く一覧で出る)。
func refreshCommands(ctx context.Context, cwd, pluginDir fspath.Abs, store session.CommandStore) {
	pctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	cmds, err := (&claude.Adapter{Bin: claudeBin}).ProbeCommands(pctx, cwd, pluginDir)
	if err != nil {
		slog.Warn("使えるコマンドの一覧を取れませんでした", "err", err)
		return
	}
	if err := store.SaveLast(ctx, cmds); err != nil {
		slog.Error("コマンドの一覧を保存できません", "err", err)
	}
}

// nopCloser は ws のソケットで待ち受けられなかったときの、閉じるものの無い io.Closer。
type nopCloser struct{}

func (nopCloser) Close() error { return nil }
