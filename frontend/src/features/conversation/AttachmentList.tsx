import { useQuery } from "@tanstack/react-query";
import { File as FileIcon, X } from "lucide-react";
import type { AttachmentView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { IconButton } from "../../ui/IconButton";
import { Spinner } from "../../ui/Spinner";

type Item = {
  key: string;
  name: string;
  // コピーを置いている途中は null
  view: AttachmentView | null;
};

type Props = {
  // 省くと、画像でも中身を取りに行かず名前だけを出す
  agentId?: string;
  items: Item[];
  // 渡すと、外すボタンを出す
  onRemove?: (key: string) => void;
  // 外せないあいだ(送っている途中)
  locked?: boolean;
};

// 添付の並び。画像は縮小表示、ほかは名前。入力欄と会話の発言で使う
export function AttachmentList({ agentId, items, onRemove, locked = false }: Props) {
  return (
    <ul aria-label="添付ファイル" className="m-0 flex list-none flex-wrap gap-2 p-0">
      {items.map((item) => (
        <li
          key={item.key}
          className="flex max-w-full items-center gap-1.5 rounded-control border border-edge bg-surface-3 p-1 text-xs text-ink"
        >
          <Preview agentId={agentId} view={item.view} />
          <span title={item.name} className="max-w-[200px] min-w-0 truncate pr-1">
            {item.name}
          </span>
          {onRemove && (
            <IconButton
              label={`${item.name} を外す`}
              icon={<X aria-hidden="true" className="size-3.5" />}
              disabled={locked}
              onClick={() => onRemove(item.key)}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

function Preview({ agentId, view }: { agentId?: string; view: AttachmentView | null }) {
  if (view === null) {
    return (
      <span className="flex size-[26px] shrink-0 items-center justify-center">
        <Spinner />
      </span>
    );
  }
  return view.image && agentId !== undefined ? <Thumbnail agentId={agentId} view={view} /> : <NoPreview />;
}

function NoPreview() {
  return (
    <span aria-hidden="true" className="flex size-[26px] shrink-0 items-center justify-center text-ink-sub">
      <FileIcon className="size-4" strokeWidth={1.8} />
    </span>
  );
}

// 画像の縮小表示。中身が無くなっていたら、ほかのファイルと同じく名前だけにする
function Thumbnail({ agentId, view }: { agentId: string; view: AttachmentView }) {
  const { api } = useApp();
  const image = useQuery({
    queryKey: queryKeys.attachment(view.id),
    queryFn: () => api.attachmentData(agentId, view.id),
    // 置いたコピーの中身は変わらない
    staleTime: Infinity,
    retry: false,
  });
  if (!image.data) return <NoPreview />;
  return (
    <img
      // 名前は隣に出している
      alt=""
      src={`data:${image.data.media};base64,${image.data.data}`}
      className="h-16 max-w-[160px] shrink-0 rounded-chip object-cover"
    />
  );
}
