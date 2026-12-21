// Package wsproto は ws の MCP サーバー(`tsumugi mcp`)とアプリ(internal/wsapi)が Unix ソケットでやり取りする JSON の形。
// 1 回の接続で、要求を JSON で 1 行送り、応答を JSON で 1 行受け取る。
package wsproto

import (
	"encoding/json"
	"fmt"
	"net"
	"time"
)

// Op の値。
const (
	OpSpawn = "spawn"
	OpMsg   = "msg"
	OpLs    = "ls"
)

// Request は ws_* の道具 1 回分の要求。Agent は呼び出し元の WS_AGENT_ID。
// spawn は Repo と Text(最初の指示)、msg は To と Text を使う。
type Request struct {
	Op    string `json:"op"`
	Agent string `json:"agent"`
	Repo  string `json:"repo,omitempty"`
	To    string `json:"to,omitempty"`
	Text  string `json:"text,omitempty"`
}

// Response は要求への応答。OK が false なら Error に理由を入れる。
// Name は spawn で作ったエージェント名、Members は ls の結果。
// Note は受け付けたが補足があるとき(msg が溜まっただけのとき)の文。
type Response struct {
	OK      bool     `json:"ok"`
	Error   string   `json:"error,omitempty"`
	Name    string   `json:"name,omitempty"`
	Members []Member `json:"members,omitempty"`
	Note    string   `json:"note,omitempty"`
}

// Member は ls に返すエージェント 1 体。Repo は github.com/<owner>/<name> の形のフルパス。
type Member struct {
	Name   string `json:"name"`
	Repo   string `json:"repo"`
	Branch string `json:"branch"`
	Status string `json:"status"`
}

// timeout は 1 回の呼び出しの上限。ws_spawn は worktree を作ってエージェントを起動するまで待つので長めにとる。
const timeout = 120 * time.Second

// Call は socket につなぎ、req を 1 行送り、応答を 1 行読む。
func Call(socket string, req Request) (Response, error) {
	conn, err := net.DialTimeout("unix", socket, timeout)
	if err != nil {
		return Response{}, fmt.Errorf("tsumugi につなげません: %w", err)
	}
	defer func() { _ = conn.Close() }()
	if err := conn.SetDeadline(time.Now().Add(timeout)); err != nil {
		return Response{}, err
	}
	if err := json.NewEncoder(conn).Encode(req); err != nil {
		return Response{}, fmt.Errorf("tsumugi に要求を送れません: %w", err)
	}
	var res Response
	if err := json.NewDecoder(conn).Decode(&res); err != nil {
		return Response{}, fmt.Errorf("tsumugi の応答を読めません: %w", err)
	}
	return res, nil
}
