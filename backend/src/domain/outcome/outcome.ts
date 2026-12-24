// 成果(差分・CI・プルリクエスト・リモート)のパッケージの窓口(Go の internal/domain/outcome に当たる)。
// 他のパッケージはここだけを import する。
export * from "./changes";
export * from "./checks";
export * from "./pullrequest";
export * from "./remote";
