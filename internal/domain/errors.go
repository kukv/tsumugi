// Package domain は全パッケージで共有するドメインエラーを定義する。
package domain

import "errors"

var (
	// ErrValidation は値の形式が不正なことを表す。
	ErrValidation = errors.New("validation failed")
	// ErrNotFound は対象が無いことを表す。
	ErrNotFound = errors.New("not found")
	// ErrConflict は状態と矛盾する操作を表す。
	ErrConflict = errors.New("conflict")
)
