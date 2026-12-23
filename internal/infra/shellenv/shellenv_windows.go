// Package shellenv はログインシェルの環境変数を取り込む infra。
// Windows のアプリは利用者の環境変数をそのまま引き継ぐので、取り込むものが無い。
package shellenv

import "context"

// Import は Windows では何もしない。
func Import(context.Context) {}
