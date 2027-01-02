import { useEffect, useId } from "react";
import { errorMessage, type RemoteAgentView, type RemoteTaskView, type RemoteView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Disclosure } from "../../ui/Disclosure";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { statusLabel } from "../workspace/agentStatus";
import { leadOf } from "../workspace/lastSeen";
import { Row } from "../workspace/SidebarRow";
import { matches } from "../workspace/taskSections";
import { taskActivity } from "../workspace/taskStatus";
import type { RemoteTarget } from "./OpenedRemote";
import { useRemoteStatus } from "./useRemote";
import { useDropGoneRemoteTasks, useRemoteTasks } from "./useRemoteTasks";

type Props = {
  // 開いている相手の会話
  selected: RemoteTarget | null;
  onOpen: (target: RemoteTarget) => void;
  // 一覧の絞り込み。空でなければ、当たるタスクの無い PC は出さない
  query?: string;
  // 絞り込みに当たるタスクがあるかを知らせる。描き直しで変えない
  onMatch?: (peerId: string, matched: boolean) => void;
};

// つないだ相手の PC のタスク。サイドバーのタスクの一覧(ul)の中に、相手ごとの li を並べる。行を押すと会話が開くだけで、相手への操作は無い
export function RemoteTasks(props: Props) {
  const peers = useRemoteStatus().data?.peers;
  useDropGoneRemoteTasks(peers);
  // 覚えた相手は切れても peers に残る。出すのは、つながっている相手だけ
  return peers?.filter((peer) => peer.connected).map((peer) => <PeerTasks key={peer.id} peer={peer} {...props} />);
}

function PeerTasks({ peer, selected, onOpen, query = "", onMatch }: { peer: RemoteView["peers"][number] } & Props) {
  const headingId = useId();
  const tasks = useRemoteTasks(peer);
  const heading = `相手の PC: ${peer.name}`;
  const filtering = query.trim() !== "";
  const listed = tasks.data?.flatMap((workspace) =>
    workspace.tasks
      .filter((task) => !filtering || matches(workspace.title, query) || matches(task.title, query))
      .map((task) => ({ task, workspace: workspace.title })),
  );
  // ID は相手が決めるので重なりうる。選んだ印は最初の 1 つにだけ付ける
  const current =
    selected?.peerId === peer.id ? listed?.find((row) => row.task.id === selected.taskId)?.task : undefined;
  const keys = rowKeys(listed?.map((row) => row.task) ?? []);
  const rows = listed?.map(({ task, workspace }, i) => (
    <TaskRows
      key={keys[i]}
      task={task}
      workspace={workspace}
      selected={task === current}
      selectedAgentId={selected?.agentId}
      onSelect={(agent) => onOpen({ peerId: peer.id, peerName: peer.name, taskId: task.id, agentId: agent?.id })}
    />
  ));

  const matched = filtering && peer.canListTasks && (listed?.length ?? 0) > 0;
  useEffect(() => {
    onMatch?.(peer.id, matched);
    return () => onMatch?.(peer.id, false);
  }, [onMatch, peer.id, matched]);
  if (filtering && !matched) return null;

  let note;
  if (!peer.canListTasks) {
    note = <p className="m-0 px-2 py-1 text-ink-sub">相手の tsumugi では使えません</p>;
  } else if (tasks.isError) {
    note = (
      <div className="flex flex-col items-start gap-1 px-2 py-1">
        <ErrorText size="2xs">{errorMessage(tasks.error)}</ErrorText>
        {/* 遅い回線でも結果が出るように、進行中の取得は捨てない */}
        <Button
          variant="secondary"
          size="sm"
          loading={tasks.isFetching}
          onClick={() => void tasks.refetch({ cancelRefetch: false })}
        >
          再試行
        </Button>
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

// 行の key。並びの番号だと、上に行が増えたときにフォーカスと開いた欄が別の行に移る。
// ID は相手が決めるので重なりうるため、その ID の何番目かを添える(重なった key は古い行を残す)
function rowKeys(rows: readonly { id: string }[]): string[] {
  const seen = new Map<string, number>();
  return rows.map(({ id }) => {
    const nth = seen.get(id) ?? 0;
    seen.set(id, nth + 1);
    return JSON.stringify([id, nth]);
  });
}

// タスクの行と、選んでいればエージェントの行。並べる決まりは手元の行と同じ
function TaskRows({
  task,
  workspace,
  selected,
  selectedAgentId,
  onSelect,
}: {
  task: RemoteTaskView;
  workspace: string;
  selected: boolean;
  selectedAgentId: string | undefined;
  onSelect: (agent: RemoteAgentView | null) => void;
}) {
  const counterpart = leadOf(task);
  const lead = counterpart?.role === "lead" ? counterpart : null;
  // 名前を渡さない版の相手のエージェントは、行にしても区別できないので出さない
  const members = lead && selected ? task.agents.filter((a) => a !== lead && (a.title || a.name)) : [];
  const current = members.find((a) => a.id === selectedAgentId);
  const open = members.filter((a) => !a.closed);
  const closed = members.filter((a) => a.closed);
  const keys = rowKeys(members);
  const agentRow = (agent: RemoteAgentView, indent: boolean) => {
    const label = agent.title || agent.name;
    const name = agent.name && agent.name !== label ? agent.name : undefined;
    return (
      <li key={keys[members.indexOf(agent)]}>
        <Row
          indent={indent}
          glyph={<StatusGlyph status={agent.status} />}
          label={label}
          sub={name}
          tooltip={name ? `${label}（${name}）` : label}
          note={<StatusNote status={agent.status} />}
          selected={agent === current}
          onClick={() => onSelect(agent)}
        />
      </li>
    );
  };
  const status = remoteStatus(task);
  return (
    <li className="flex flex-col gap-px">
      <Row
        glyph={<StatusGlyph status={status} />}
        label={task.title}
        labelTitle={task.title}
        sub={workspace}
        subTitle={workspace}
        narrowSub
        note={<StatusNote status={status} />}
        selected={selected && !current}
        onClick={() => onSelect(counterpart)}
      />
      {open.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-px p-0">{open.map((a) => agentRow(a, true))}</ul>
      )}
      {closed.length > 0 && (
        <div className="pl-5">
          <Disclosure quiet summary={<span>クローズ済み {closed.length}</span>}>
            <ul className="m-0 flex list-none flex-col gap-px p-0">{closed.map((a) => agentRow(a, false))}</ul>
          </Disclosure>
        </div>
      )}
    </li>
  );
}

// 手元の行と違い、対応待ちは相手の PC のものだと分かる文にする。エージェントの行にも使う
function StatusNote({ status }: { status: RemoteAgentView["status"] }) {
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
