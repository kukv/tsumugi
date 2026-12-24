// エージェントの成果(差分、PR、CI)のまとめと判定(Go の internal/domain/outcome に当たる)。

// エージェントのブランチの変更の量。
export class Changes {
  // files、added、deleted は origin/<Base>... からのコミット済みの差分
  readonly files: number;
  readonly added: number;
  readonly deleted: number;
  readonly commits: number; // origin/<Base> より進んだコミットの数
  readonly uncommitted: number; // 未コミットのファイルの数

  constructor(init: {
    readonly files?: number;
    readonly added?: number;
    readonly deleted?: number;
    readonly commits?: number;
    readonly uncommitted?: number;
  }) {
    this.files = init.files ?? 0;
    this.added = init.added ?? 0;
    this.deleted = init.deleted ?? 0;
    this.commits = init.commits ?? 0;
    this.uncommitted = init.uncommitted ?? 0;
  }

  // PR を作れるだけのコミットがあるかを返す。
  canOpenPullRequest(): boolean {
    return this.commits > 0;
  }
}
