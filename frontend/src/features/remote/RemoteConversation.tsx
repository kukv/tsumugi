import { ListPlus } from "lucide-react";
import { memo, type ReactNode, useRef, useState } from "react";
import {
  errorMessage,
  type ItemView,
  type RemoteAgentView,
  type RemoteTaskView,
  type RemoteView,
} from "../../api/client";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { cx } from "../../ui/cx";
import { EmptyState } from "../../ui/EmptyState";
import { ErrorState } from "../../ui/ErrorState";
import { Message } from "../../ui/Message";
import { Spinner } from "../../ui/Spinner";
import { AttachmentList } from "../conversation/AttachmentList";
import { clock, Divider, Inset, viaAuthor } from "../conversation/itemParts";
import { PermissionSummary, permissionStatusLabels } from "../conversation/PermissionCard";
import { Answers, questionStatusLabels } from "../conversation/QuestionCard";
import { Scroller } from "../conversation/Scroller";
import { WorkGroup } from "../conversation/WorkGroup";
import { appSender, appToUserSender, displayName, isLeadName, leadLabel } from "../workspace/agentStatus";
import { ItemBoundary } from "./ItemBoundary";
import { RemoteComposer } from "./RemoteComposer";
import type { RemoteDrafts } from "./remoteDrafts";
import { FormatterContext, newFormatter, RemoteMarkdown } from "./RemoteMarkdown";
import { useRemoteTimeline } from "./useRemoteTimeline";

// つないだ相手の会話。相手の PC への操作は、下の入力欄から文を送ることだけ。
// 手元の TimelineItem と Composer は使わず、返事を送る部品も添付の中身を取る部品も載せない(ID が手元と同じでも届かないように)

type Peer = RemoteView["peers"][number];

// エージェントの表示の名前。表示名を渡さない版の相手は title が、名前も渡さない版は name も空
function remoteAgentLabel(agent: RemoteAgentView): string {
  return agent.role === "lead" ? leadLabel : agent.title || agent.name;
}

// 会話の見出し。帯の高さと余白は、手元の ConversationHeader と同じく置く側が決める
export function RemoteConversationHeader({
  peerName,
  task,
  agent,
}: {
  peerName: string;
  task: RemoteTaskView | undefined;
  agent: RemoteAgentView | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {/* タスク名と PC 名は相手が決めた文字なので、長ければ切る */}
      {task && (
        <h1 title={task.title} className="m-0 min-w-0 truncate text-ui font-semibold">
          {task.title}
        </h1>
      )}
      {agent && (
        <span title={remoteAgentLabel(agent)} className="ml-1.5 min-w-0 truncate text-xs text-ink-sub">
          {remoteAgentLabel(agent)}
        </span>
      )}
      <span
        title={peerName}
        className="ml-1.5 max-w-48 shrink-0 truncate rounded-chip border border-edge px-1.5 text-2xs text-ink-sub"
      >
        {peerName}
      </span>
    </div>
  );
}

type Props = {
  peerName: string;
  // 無ければ、取り消したか、設定がオフ
  peer: Peer | undefined;
  // タスクの一覧がまだ無ければ、取得中か失敗
  listing?: { error: string | undefined; retrying: boolean; retry: () => void } | undefined;
  // 無ければ、相手の PC でアーカイブか削除された
  task: RemoteTaskView | undefined;
  agent: RemoteAgentView | undefined;
  // 相手への書きかけ。会話を移っても残るよう、外側が持つ
  drafts: RemoteDrafts;
  // 手元のタスクに戻る
  onLeave: () => void;
};

// 会話を取る部品は Conversation だけに載せる。切れたら外れて中身が消え、戻ったら取り直す
export function RemoteConversation({ peerName, peer, listing, task, agent, drafts, onLeave }: Props) {
  if (!peer?.connected) {
    return (
      <Centered>
        <div className="flex min-w-0 flex-col items-center gap-3 text-center">
          {/* 名前は相手が決めた文字で、空白が無くても折り返す */}
          <p className="m-0 max-w-full wrap-anywhere text-ink">{peerName} との接続が切れました</p>
          <Button variant="secondary" size="sm" onClick={onLeave}>
            手元のタスクに戻る
          </Button>
        </div>
      </Centered>
    );
  }
  if (!peer.canReadTimeline) return <Centered>相手の tsumugi では使えません</Centered>;
  if (listing) {
    return (
      <Centered>
        {listing.error === undefined ? (
          <Spinner />
        ) : (
          <ErrorState message={listing.error} onRetry={listing.retry} retrying={listing.retrying} />
        )}
      </Centered>
    );
  }
  if (task && task.agents.length === 0) {
    return (
      <Centered>
        <EmptyState
          icon={<ListPlus aria-hidden="true" className="size-6" strokeWidth={1.6} />}
          title="このタスクにはエージェントがいません"
        />
      </Centered>
    );
  }
  if (!task || !agent) return <Centered>相手の PC にこのタスクかエージェントはありません</Centered>;
  return (
    // 別の会話へ移ったら、スクロールの位置と開いた作業を引き継がない
    <section key={JSON.stringify([peer.id, agent.id])} aria-label="会話" className="flex min-h-0 flex-1 flex-col">
      <Conversation peer={peer} agent={agent} agents={task.agents} />
      <div className="mx-auto w-full max-w-[780px] shrink-0 px-6 pb-5">
        {peer.canSend ? (
          <RemoteComposer
            peerId={peer.id}
            peerName={peer.name}
            agentId={agent.id}
            agentLabel={remoteAgentLabel(agent)}
            drafts={drafts}
          />
        ) : (
          <p className="m-0 rounded-[18px] border border-edge bg-surface-2 px-4 py-3 text-center break-words text-ink-sub">
            相手の tsumugi では使えません
          </p>
        )}
      </div>
    </section>
  );
}

// 手元の Timeline と同じく、Shell の描き直しで会話の全体(Markdown)を描き直さないよう memo にする
const Conversation = memo(function Conversation({
  peer,
  agent,
  agents,
}: {
  peer: Peer;
  agent: RemoteAgentView;
  agents: RemoteAgentView[];
}) {
  const timeline = useRemoteTimeline(peer.id, agent.id);
  const [formatter] = useState(newFormatter);
  // 通知から開くことは無いので、置き先は無い
  const focusTarget = useRef<HTMLDivElement>(null);
  if (timeline.isPending) {
    return (
      <Centered>
        <Spinner />
      </Centered>
    );
  }
  if (timeline.isError) {
    return (
      <Centered>
        <ErrorState
          message={errorMessage(timeline.error)}
          // 遅い回線でも結果が出るように、進行中の取得は捨てない
          onRetry={() => void timeline.refetch({ cancelRefetch: false })}
          retrying={timeline.isFetching}
        />
      </Centered>
    );
  }
  const { omitted, items } = timeline.data;
  if (omitted === 0 && items.length === 0) return <Centered>まだやり取りはありません</Centered>;
  formatter.keep(new Set(items.flatMap((item) => [item.text, ...item.tools.map((t) => t.text)])));
  // 上限を超えたときに、新しい文ほど整って出るよう、新しいほうから先に整える
  for (const item of [...items].reverse()) if (isFormatted(item)) formatter.format(item.text);
  return (
    <FormatterContext.Provider value={formatter}>
      <Scroller
        items={items}
        // 古い項目が省かれて件数が変わらなくても、新しい項目が来たら下へ送る
        count={omitted + items.length}
        fetching={timeline.isFetching}
        editorOpen={false}
        focusTarget={focusTarget}
        focusable
      >
        {omitted > 0 && (
          <p className="m-0 text-center text-xs text-ink-sub">
            これより前の {omitted} 項目は相手の PC で確かめてください
          </p>
        )}
        {items.map((item, i) => (
          // 省いた分を足すと、古い項目が省かれても同じ行が同じ key になる
          <ItemBoundary key={omitted + i} source={item} fallback={<Unsupported />}>
            <RemoteItem peer={peer} agent={agent} agents={agents} item={item} />
          </ItemBoundary>
        ))}
      </Scroller>
    </FormatterContext.Provider>
  );
});

// この版で出せない項目
function Unsupported() {
  return (
    <Inset>
      <Banner tone="info">この版では表示できません</Banner>
    </Inset>
  );
}

// 時系列の代わりに、真ん中に出すもの
function Centered({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-ink-sub">{children}</div>;
}

type ItemProps = {
  peer: Peer;
  agent: RemoteAgentView;
  agents: RemoteAgentView[];
  item: ItemView;
};

// 時系列の 1 項目
function RemoteItem({ peer, agent, agents, item }: ItemProps) {
  switch (item.kind) {
    case "message":
      return <RemoteMessage peer={peer} agent={agent} agents={agents} item={item} />;
    case "work":
      return (
        <Inset>
          <WorkGroup
            tools={item.tools.map((t) => (t.peer === "" ? t : { ...t, peer: displayName(t.peer, agents) }))}
            Body={RemoteMarkdown}
          />
        </Inset>
      );
    case "permission":
      return (
        <Inset>
          <PermissionSummary
            status={item.permission === "pending" ? waitingOnPeer : permissionStatusLabels[item.permission]}
            toolName={item.toolName}
            // 要約の文で届く(入力の JSON は届かない)
            summary={item.input}
          />
        </Inset>
      );
    case "question":
      return (
        <Inset>
          <RemoteQuestion item={item} />
        </Inset>
      );
    case "error":
      return (
        <Inset>
          <Banner tone="danger">{item.text}</Banner>
        </Inset>
      );
    case "compacted":
      return <Divider>会話が圧縮されました</Divider>;
    case "cleared":
      return <Divider>会話がクリアされました</Divider>;
    case "unsupported":
      return <Unsupported />;
    default:
      // 型の上では来ない。届いても何も出さない
      item.kind satisfies never;
      return null;
  }
}

const waitingOnPeer = "相手の PC で対応待ち";

// 本文を整えて出す項目か。相手の PC の人の発言、別の PC から届いた文、利用者への知らせは、書いたまま出す
function isFormatted(item: ItemView): boolean {
  return (
    item.kind === "message" &&
    item.via === "" &&
    item.from !== appToUserSender &&
    !(item.role === "user" && item.from === "")
  );
}

function RemoteMessage({ peer, agent, agents, item }: ItemProps) {
  // 相手の PC のアプリからの知らせ。この PC のアプリの案内に見えないようにする
  if (item.via === "" && (item.from === appSender || item.from === appToUserSender)) {
    return (
      <Inset>
        <Banner tone="info">
          <p className="mb-1 font-semibold">相手の PC の tsumugi からの通知</p>
          {isFormatted(item) ? <RemoteMarkdown source={item.text} /> : item.text}
        </Banner>
      </Inset>
    );
  }
  const fromUser = item.role === "user";
  // 名前の無い利用者の発言は、相手の PC の人のもの(手元の「あなた」と取り違えない)
  // via の名前は渡ってこないので、相手の会話では名前の行を出さない
  const via = item.via !== "";
  const author = !fromUser
    ? remoteAgentLabel(agent)
    : via
      ? viaAuthor
      : item.from === ""
        ? peer.name
        : displayName(item.from, agents);
  const lead = fromUser ? isLeadName(item.from) : agent.role === "lead";
  return (
    <Message
      author={author}
      to={fromUser || item.to === "" ? undefined : displayName(item.to, agents)}
      initial={author.charAt(0).toUpperCase()}
      tone={fromUser && (via || item.from === "") ? "user" : lead ? "lead" : "agent"}
      side={item.outgoing ? "right" : "left"}
      time={clock(item.at)}
      failure={item.failure || undefined}
    >
      {isFormatted(item) ? <RemoteMarkdown source={item.text} /> : item.text}
      {item.attachments.length > 0 && (
        <div className={cx(item.text !== "" && "mt-2")}>
          {/* ID は届かないので、key は並びの番号。agentId を渡さず、中身は取りに行かない */}
          <AttachmentList items={item.attachments.map((view, i) => ({ key: String(i), name: view.name, view }))} />
        </div>
      )}
    </Message>
  );
}

// 質問は読むだけ。返事待ちでも、押せる部品にしない
function RemoteQuestion({ item }: { item: ItemView }) {
  const pending = item.permission === "pending";
  const status = pending ? waitingOnPeer : questionStatusLabels[item.permission];
  return (
    <Card tone="warning">
      <div className="flex flex-col gap-3">
        {status && <p className="m-0 text-xs text-waiting">{status}</p>}
        {pending ? (
          // 相手が決めた文は重なりうるので、key は並びの番号
          item.questions.map((q, i) => (
            <div key={i} className="flex flex-col gap-1 break-words">
              {q.header && <span className="text-2xs text-ink-sub">{q.header}</span>}
              <p className="m-0 text-ui text-ink">{q.text}</p>
              <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
                {q.options.map((o, j) => (
                  <li key={j} className="text-ui text-ink">
                    {o.label}
                    {o.description && <span className="block text-xs text-ink-sub">{o.description}</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : (
          <Answers item={item} />
        )}
      </div>
    </Card>
  );
}
