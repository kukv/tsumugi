import { useId } from "react";
import { errorMessage, type RemoteTaskView, type RemoteView } from "../../api/client";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { statusLabel } from "../workspace/agentStatus";
import { taskActivity } from "../workspace/taskStatus";
import { useRemoteStatus } from "./useRemote";
import { useDropGoneRemoteTasks, useRemoteTasks } from "./useRemoteTasks";

// つないだ相手の PC のタスク。サイドバーのタスクの一覧(ul)の中に、相手ごとの li を並べる。表示だけで操作は無い
export function RemoteTasks() {
  const peers = useRemoteStatus().data?.peers;
  useDropGoneRemoteTasks(peers);
  return peers?.map((peer) => <PeerTasks key={peer.id} peer={peer} />);
}

function PeerTasks({ peer }: { peer: RemoteView["peers"][number] }) {
  const headingId = useId();
  const tasks = useRemoteTasks(peer);
  const heading = `相手の PC: ${peer.name}`;
  const rows = tasks.data?.flatMap((workspace) =>
    workspace.tasks.map((task) => <TaskRow key={task.id} task={task} workspace={workspace.title} />),
  );

  let note;
  if (!peer.canListTasks) {
    note = <p className="m-0 px-2 py-1 text-ink-sub">相手の tsumugi では使えません</p>;
  } else if (tasks.isError) {
    note = (
      <div className="px-2 py-1">
        <ErrorText size="2xs">{errorMessage(tasks.error)}</ErrorText>
      </div>
    );
  } else if (!rows) {
    note = (
      <div className="flex justify-center p-2 text-ink-sub">
        <Spinner />
      </div>
    );
  } else if (rows.length === 0) {
    note = <p className="m-0 px-2 py-1 text-ink-sub">まだありません</p>;
  }

  return (
    <li className="mt-2 flex shrink-0 flex-col">
      {/* 名前は相手が決めた文字なので、長ければ切る */}
      <h3
        id={headingId}
        title={heading}
        className="m-0 block h-7 shrink-0 truncate px-2 text-2xs leading-7 font-semibold text-ink-sub"
      >
        {heading}
      </h3>
      {peer.canListTasks && rows && rows.length > 0 && (
        <ul aria-labelledby={headingId} className="m-0 flex list-none flex-col gap-px p-0">
          {rows}
        </ul>
      )}
      {note}
    </li>
  );
}

// 手元のタスクの行と同じ決め方。知らない状態は、対応待ちでも作業中でもなければ、状態不明にする
function remoteStatus(task: RemoteTaskView) {
  const activity = taskActivity(task);
  return activity === "idle" && task.agents.some((a) => a.status === "unknown") ? "unknown" : activity;
}

function TaskRow({ task, workspace }: { task: RemoteTaskView; workspace: string }) {
  const status = remoteStatus(task);
  return (
    <li className="flex h-8 shrink-0 items-center gap-2 pr-2.5 pl-2 text-ink/85">
      <StatusGlyph status={status} />
      <span title={task.title} className="min-w-0 flex-1 truncate">
        {task.title}
      </span>{" "}
      <span title={workspace} className="max-w-24 shrink-0 truncate text-2xs text-ink-sub">
        {workspace}
      </span>{" "}
      <span className="shrink-0 text-2xs">
        <StatusNote status={status} />
      </span>
    </li>
  );
}

function StatusNote({ status }: { status: ReturnType<typeof remoteStatus> }) {
  if (status === "unknown") return <span className="text-ink-sub">状態不明</span>;
  const label = statusLabel(status);
  if (status !== "waiting") return <span className="sr-only">{label}</span>;
  return (
    <span title={`相手の PC で${label}`} className="font-medium text-waiting">
      <span aria-hidden="true">{label}</span>
      <span className="sr-only">相手の PC で{label}</span>
    </span>
  );
}
