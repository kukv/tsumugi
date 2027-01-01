import type { BlockerView } from "../../api/client";
import { Card } from "../../ui/Card";
import { submoduleWarning } from "./closeCheck";

// 消すと失う変更を、worktree ごとに並べる
export function Blockers({ blockers }: { blockers: BlockerView[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {blockers.map((b) => (
        <li key={b.worktree}>
          <Card>
            <div className="flex flex-col gap-1">
              <span className="font-semibold">{b.agent}</span>
              <span className="font-mono text-xs break-all text-ink-sub">{b.worktree}</span>
              {b.uncommitted.length > 0 && (
                <>
                  <span className="text-xs text-ink-sub">未コミットのファイル</span>
                  <ul className="m-0 flex list-none flex-col p-0 font-mono text-xs">
                    {b.uncommitted.map((file) => (
                      <li key={file} className="break-all">
                        {file}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {b.unpushed > 0 && <span className="text-xs">未 push のコミット {b.unpushed} 件</span>}
              {b.submodules && <span className="text-xs">{submoduleWarning}</span>}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}
