// Package mcp は同梱プラグインの MCP サーバー ws(`tsumugi mcp`)の入口。
// 道具 ws_msg / ws_ls / ws_spawn / ws_branch の呼び出しを、WS_SOCKET のアプリに wsproto.Call で中継する。
package mcp

import (
	"context"
	"errors"
	"io"
	"log/slog"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/kukv/tsumugi/internal/wsproto"
)

// errOutside は tsumugi が起動したセッションの外(WS_SOCKET か WS_AGENT_ID が無い)で道具を呼んだときのエラー。
var errOutside = errors.New("tsumugi の外では使えません")

type msgInput struct {
	To   string `json:"to" jsonschema:"宛先。orchestrator か、同じタスクのエージェント名"`
	Text string `json:"text" jsonschema:"送る本文"`
}

type spawnInput struct {
	Repo        string `json:"repo" jsonschema:"作業するリポ。タスクで選んだリポの名前か、github.com/<owner>/<name> の形のフルパス"`
	Branch      string `json:"branch,omitempty" jsonschema:"ブランチ名。このタスクで最初に ws_spawn するときは必ず渡す。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う。タスクの全リポで同じ名前を使うので、2 回目からは省ける"`
	Instruction string `json:"instruction" jsonschema:"エージェントに渡す最初の指示"`
}

type branchInput struct {
	Name string `json:"name" jsonschema:"ブランチ名。英小文字と数字とハイフンで、内容が分かる 2〜4 語（例: align-callback-url）。利用者の指示かリポの決まりがあれば従う"`
}

type lsInput struct{}

// Run は in と out で MCP を話し、in が閉じるか ctx が取り消されるまで戻らない。終了コードを返す。
// out は MCP の通信路なので、ログは標準エラー(slog の既定)にだけ出す。
func Run(ctx context.Context, in io.Reader, out io.Writer, getenv func(string) string) int {
	t := &sdk.IOTransport{Reader: io.NopCloser(in), Writer: nopWriteCloser{out}}
	if err := newServer(getenv).Run(ctx, t); err != nil && !errors.Is(err, context.Canceled) {
		slog.Error("ws の MCP サーバーが止まりました", "err", err)
		return 1
	}
	return 0
}

type nopWriteCloser struct{ io.Writer }

func (nopWriteCloser) Close() error { return nil }

// client は呼び出し元の環境変数で名乗って、アプリのソケットを呼ぶ。
type client struct {
	socket string
	agent  string
}

// call は req に呼び出し元を入れてアプリに送る。アプリが断ったら(OK false)その理由をエラーにする。
func (c client) call(req wsproto.Request) (wsproto.Response, error) {
	if c.socket == "" || c.agent == "" {
		return wsproto.Response{}, errOutside
	}
	req.Agent = c.agent
	res, err := wsproto.Call(c.socket, req)
	if err != nil {
		return wsproto.Response{}, err
	}
	if !res.OK {
		return wsproto.Response{}, errors.New(res.Error)
	}
	return res, nil
}

// newServer は道具を登録したサーバーを返す。ws_spawn は WS_ROLE が orchestrator のとき、ws_branch は agent のときだけ出す。
// 環境変数が欠けていてもサーバーは立て、道具を呼んだときにエラーを返す。
func newServer(getenv func(string) string) *sdk.Server {
	c := client{socket: getenv("WS_SOCKET"), agent: getenv("WS_AGENT_ID")}
	s := sdk.NewServer(&sdk.Implementation{Name: "ws", Version: "0.1.0"}, nil)

	sdk.AddTool(s, &sdk.Tool{
		Name:        "ws_msg",
		Description: "同じタスクの相手にメッセージを送る。宛先は orchestrator かエージェント名。アプリが受け付けた時点で返り、相手が読むのは待たない。返事は相手からのメッセージとして後で届く。",
	}, func(_ context.Context, _ *sdk.CallToolRequest, in msgInput) (*sdk.CallToolResult, any, error) {
		res, err := c.call(wsproto.Request{Op: wsproto.OpMsg, To: in.To, Text: in.Text})
		if err != nil {
			return nil, nil, err
		}
		if res.Note != "" {
			return text(res.Note), nil, nil
		}
		return text(in.To + " に送りました"), nil, nil
	})

	sdk.AddTool(s, &sdk.Tool{
		Name:        "ws_ls",
		Description: "同じタスクのエージェント(オーケストレーターは含めない)の名前、リポ、ブランチ、状態を一覧する。",
	}, func(_ context.Context, _ *sdk.CallToolRequest, _ lsInput) (*sdk.CallToolResult, any, error) {
		res, err := c.call(wsproto.Request{Op: wsproto.OpLs})
		if err != nil {
			return nil, nil, err
		}
		return text(res.Text), nil, nil
	})

	if getenv("WS_ROLE") == "orchestrator" {
		sdk.AddTool(s, &sdk.Tool{
			Name:        "ws_spawn",
			Description: "タスクのリポにエージェントを 1 体作り、最初の指示を渡す。worktree とブランチを作ってエージェントを起動し、最初の指示を渡すまで待ってから、新しいエージェントの名前を返す(エージェントの返事は待たない)。呼ぶたびに新しいエージェントを作る(同じリポでも 2 体目になる)ので、作ったエージェントへの続きの指示は ws_msg で送り、ws_spawn で作り直さない。",
		}, func(_ context.Context, _ *sdk.CallToolRequest, in spawnInput) (*sdk.CallToolResult, any, error) {
			res, err := c.call(wsproto.Request{Op: wsproto.OpSpawn, Repo: in.Repo, Branch: in.Branch, Text: in.Instruction})
			if err != nil {
				return nil, nil, err
			}
			return text(res.Name), nil, nil
		})
	}

	if getenv("WS_ROLE") == "agent" {
		sdk.AddTool(s, &sdk.Tool{
			Name:        "ws_branch",
			Description: "担当の worktree にブランチを切り、そこへ移る。コードを変える前に 1 回だけ呼ぶ。調べるだけなら呼ばない。未コミットの変更は残る。ブランチがもうあれば使えない",
		}, func(_ context.Context, _ *sdk.CallToolRequest, in branchInput) (*sdk.CallToolResult, any, error) {
			res, err := c.call(wsproto.Request{Op: wsproto.OpBranch, Branch: in.Name})
			if err != nil {
				return nil, nil, err
			}
			return text("ブランチ " + res.Name + " を切りました。このブランチで作業してください"), nil, nil
		})
	}
	return s
}

func text(s string) *sdk.CallToolResult {
	return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: s}}}
}
