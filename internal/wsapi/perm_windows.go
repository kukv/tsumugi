package wsapi

// restrictSocket は Windows では何もしない。Windows の Chmod は読み取り専用の印を変えるだけで、接続する人を絞れない。
func restrictSocket(string) error {
	return nil
}
