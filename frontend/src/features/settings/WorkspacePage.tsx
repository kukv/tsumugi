import { type ReactNode, useId, useLayoutEffect } from "react";
import type { WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import type { DialogTarget } from "../../app/useShellDialog";
import { Button } from "../../ui/Button";
import { useWorkspaceActions } from "../workspace/useWorkspaceActions";
import { useKeepFocus } from "./useKeepFocus";

type Props = {
  workspace: WorkspaceView;
  onDirtyChange: (dirty: boolean) => void;
  onOpenDialog: (target: DialogTarget) => void;
  onOpenPolicy: (name: string) => void;
};

export function WorkspacePage({ workspace, onDirtyChange, onOpenDialog, onOpenPolicy }: Props) {
  const heading = useId();
  const { platform } = useApp();
  const { setSpecReview, setSandbox, removeGroup } = useWorkspaceActions();
  const { name, title, dir, specReview, sandbox, groups } = workspace;
  const noSandbox = platform === "windows";

  useKeepFocus();
  useLayoutEffect(() => onDirtyChange(false), [onDirtyChange]);

  const dialogButton = (kind: "renameWorkspace" | "editPolicy" | "closeWorkspace", label: string) => (
    <Button
      variant={kind === "closeWorkspace" ? "danger" : "secondary"}
      onClick={(e) => {
        e.currentTarget.focus();
        onOpenDialog({ kind, name });
      }}
    >
      {label}
    </Button>
  );

  return (
    <section aria-labelledby={heading}>
      <h2 id={heading} className="mt-0 mb-1 text-lg font-semibold">
        {title}
      </h2>
      <p className="m-0 break-all text-ink-sub">{dir}</p>
      <dl className="mt-5 mb-0 divide-y divide-line border-y border-line">
        <Setting label="表示名">{dialogButton("renameWorkspace", "名前を変更")}</Setting>
        <Setting label="グループ">
          <div className="flex flex-col items-end gap-1.5">
            {groups.map((group) => (
              <div key={group.id} className="flex flex-wrap items-center justify-end gap-2">
                <span className="wrap-break-word">{group.title}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`${group.title} の名前を変更`}
                  onClick={(e) => {
                    e.currentTarget.focus();
                    onOpenDialog({ kind: "renameGroup", workspace: name, groupId: group.id });
                  }}
                >
                  名前を変更
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`${group.title} を解除`}
                  onClick={() => removeGroup.mutate({ name, groupId: group.id })}
                >
                  解除
                </Button>
              </div>
            ))}
            <Button
              variant="secondary"
              size="sm"
              onClick={(e) => {
                e.currentTarget.focus();
                onOpenDialog({ kind: "newGroup", workspace: name });
              }}
            >
              グループを追加
            </Button>
          </div>
        </Setting>
        <Setting label="方針">
          {dialogButton("editPolicy", "方針を編集")}
          <Button variant="secondary" onClick={() => onOpenPolicy(name)}>
            方針を開く
          </Button>
        </Setting>
        <Setting label="spec の承認">
          <Button
            variant="secondary"
            aria-pressed={specReview}
            loading={setSpecReview.isPending}
            onClick={() => setSpecReview.mutate({ name, on: !specReview })}
          >
            {specReview ? "spec の承認: オン" : "spec の承認: オフ"}
          </Button>
        </Setting>
        <Setting label="サンドボックス">
          <Button
            variant="secondary"
            disabled={noSandbox}
            aria-pressed={noSandbox ? undefined : sandbox}
            loading={setSandbox.isPending}
            onClick={() => setSandbox.mutate({ name, on: !sandbox })}
          >
            {noSandbox ? "サンドボックスなし" : sandbox ? "サンドボックス: オン" : "サンドボックス: オフ"}
          </Button>
        </Setting>
      </dl>
      <div className="mt-5">{dialogButton("closeWorkspace", `${title} を削除`)}</div>
    </section>
  );
}

function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-3">
      <dt className="font-medium">{label}</dt>
      <dd className="m-0 flex flex-wrap gap-2">{children}</dd>
    </div>
  );
}
