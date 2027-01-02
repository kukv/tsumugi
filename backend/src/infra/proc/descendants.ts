// 子孫ごと止めるときに、どのプロセスを止めるかを決める。OS の一覧の文字を読むだけで、起動もシグナルも送らない。
// 選ぶのは、親をたどって root の子孫だと分かったものだけ。名前やコマンドの文では選ばない。

type Row = { readonly pid: number; readonly ppid: number };

// descend は roots と、rows の親子でたどれる子孫の pid。0 と 1 は親とみなさない(親の居なくなったものが集まる)。
function descend(rows: readonly Row[], roots: Iterable<number>): Set<number> {
  const found = new Set(roots);
  // 子が親より先に並んでいてもたどれるよう、増えなくなるまで回す
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const r of rows) if (r.ppid > 1 && found.has(r.ppid)) found.add(r.pid);
  }
  return found;
}

// posixTargets は、ps の「pid 親 グループ」の一覧から、root の子孫のうち root のグループに居ないものの、kill に渡す値を返す。
// 子孫が長のグループは負の値でグループごと、長が子孫でないグループに居るものは、その 1 つだけにする。
export function posixTargets(list: string, root: number): number[] {
  const rows = list.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(l);
    return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]) }];
  });
  const found = descend(rows, [root]);
  return rows
    .filter((r) => r.pid > 1 && found.has(r.pid) && r.pgid !== root)
    .map((r) => (r.pid === r.pgid ? -r.pid : r.pid));
}

// gitBashTargets は、taskkill /T で止めたもの(killed はその出力)の子孫のうち、Git Bash の中の親子(ps -el の list)でしか
// たどれないものの、Windows の pid を返す。own は止めてはいけないもの(tsumugi とその親をたどったもの)で、選ばず、そこからたどりもしない。
// taskkill の文は Windows の言語で変わり、文字コードも違う。文の形は見ずに数字だけを拾い、Git Bash の一覧にある pid と突き合わせる。
// root の番号が出力に無ければ、読めない出力とみなして undefined。
export function gitBashTargets(
  list: string,
  killed: Uint8Array,
  root: number,
  own: ReadonlySet<number>,
): number[] | undefined {
  // latin1 なら、どの文字コードでも ASCII の数字がそのまま残る
  const numbers = new Set(Array.from(Buffer.from(killed).toString("latin1").matchAll(/\d+/g), (m) => Number(m[0])));
  if (!numbers.has(root)) return undefined;
  const rows = list.split(/\r?\n/).flatMap((l) => {
    // 状態の 1 文字(無いこともある)、Git Bash の pid、親、グループ、Windows の pid
    const m = /^\s*[A-Z]?\s*(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/.exec(l);
    const row = { pid: Number(m?.[1]), ppid: Number(m?.[2]), win: Number(m?.[3]) };
    return m === null || own.has(row.win) ? [] : [row];
  });
  const found = descend(
    rows,
    rows.filter((r) => numbers.has(r.win)).map((r) => r.pid),
  );
  return rows.filter((r) => found.has(r.pid) && !numbers.has(r.win)).map((r) => r.win);
}

// ancestors は pid と、「pid 親」の一覧で親をたどったもの。
export function ancestors(list: string, pid: number): Set<number> {
  const parents = new Map(
    Array.from(list.matchAll(/^\s*(\d+)\s+(\d+)\s*$/gm), (m) => [Number(m[1]), Number(m[2])] as const),
  );
  const found = new Set<number>();
  for (let p: number | undefined = pid; p !== undefined && !found.has(p); p = parents.get(p)) found.add(p);
  return found;
}
