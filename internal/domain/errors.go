// Package domain は全パッケージで共有するドメインエラーを定義する。
package domain

import "errors"

var (
	// ErrValidation は値の形式が不正なことを表す。
	ErrValidation = errors.New("入力が正しくありません")
	// ErrNotFound は対象が無いことを表す。
	ErrNotFound = errors.New("見つかりません")
	// ErrConflict は状態と矛盾する操作を表す。
	ErrConflict = errors.New("いまの状態ではできません")
)
