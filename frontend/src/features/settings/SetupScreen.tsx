import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useId, useState } from "react";
import { errorMessage, type SettingsView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { type Locations, LocationsFields, useLocationsReady } from "./LocationsFields";

// 窓の地はつかんで動かせる。カードの中は押せるように外す
const drag = { "--wails-draggable": "drag" } as CSSProperties;
const noDrag = { "--wails-draggable": "no-drag" } as CSSProperties;

// 初回の設定画面。置き場所が決まるまで、シェルの代わりにこれだけを出す。
// 「始める」で保存したら設定とツリーを取り直し、設定が整えばシェルに替わる
export function SetupScreen({ initial }: { initial: SettingsView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const titleId = useId();
  const [value, setValue] = useState<Locations>({ repoRoots: initial.repoRoots, workspaceRoot: initial.workspaceRoot });
  const suggestion = useQuery({ queryKey: ["suggested-repo-root"], queryFn: () => api.suggestedRepoRoot() });
  const ready = useLocationsReady(value);
  const start = useMutation({
    mutationFn: () => api.saveLocations({ repoRoots: value.repoRoots, workspaceRoot: value.workspaceRoot.trim() }),
    // 取り込みに失敗しても保存はされている。理由を出し、もう一度押せば取り込み直す
    onSuccess: () =>
      Promise.all(
        [["settings"], ["tree"], ["repos"]].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
  });
  const change = (next: Locations) => {
    setValue(next);
    if (start.isError) start.reset();
  };

  return (
    <div style={drag} className="flex h-full items-center justify-center overflow-y-auto bg-glass p-6">
      <main
        aria-labelledby={titleId}
        style={noDrag}
        className="flex w-full max-w-[560px] flex-col gap-5 rounded-pane bg-surface p-6 shadow-pane"
      >
        <div className="flex flex-col gap-1">
          <h1 id={titleId} className="m-0 text-lg font-semibold text-ink">
            はじめに
          </h1>
          <p className="m-0 text-ink-sub">
            リポジトリの置き場所と、タスクを作るワークスペースの置き場所を決めます。あとから設定で変えられます。
          </p>
        </div>
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !start.isPending) start.mutate();
          }}
        >
          <LocationsFields
            value={value}
            onChange={change}
            suggestion={suggestion.data ?? ""}
            createNote="始めるときに作ります"
            disabled={start.isPending}
          />
          {start.isError && (
            <p role="alert" className="m-0 text-xs text-danger">
              {errorMessage(start.error)}
            </p>
          )}
          <div className="flex justify-end">
            <Button variant="primary" type="submit" disabled={!ready} loading={start.isPending}>
              始める
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
