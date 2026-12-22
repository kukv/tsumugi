import type { Meta, StoryObj } from "@storybook/react-vite";
import { Message } from "./Message";

const meta: Meta<typeof Message> = { title: "ui/Message", component: Message };
export default meta;

// あなた(右。頭文字なし) / 相手(左) / 改行を含む長い本文
export const Tones: StoryObj<typeof Message> = {
  render: () => (
    <div className="flex w-[780px] flex-col gap-4 bg-surface p-6">
      <Message author="あなた" initial="あ" tone="user" side="right" time="10:43">
        redirect_uris に新しいコールバックを追加して。br-cluster 側は /auth/callback に統一する
      </Message>
      <Message author="zitadel-tf" initial="Z" tone="agent" side="left" time="10:47">
        redirect_uri は末尾スラッシュあり・なしのどちらに揃えますか？
      </Message>
      <Message author="zitadel-tf" initial="Z" tone="agent" side="left" time="10:52">
        {"main.tf を直しました。\n- redirect_uris に https://auth.example.com/auth/callback を追加\n- terraform plan は 1 to change"}
      </Message>
    </div>
  ),
};

// 送り手の種類 × 置く側 × 宛先の有無。エージェントの会話ではオーケストレーターが右、
// オーケストレーターの会話ではオーケストレーター自身とエージェントの報告が左
export const 送り手と宛先: StoryObj<typeof Message> = {
  render: () => (
    <div className="flex w-[780px] flex-col gap-4 bg-surface p-6">
      <Message author="オーケストレーター" initial="オ" tone="orchestrator" side="right" time="10:01">
        ingress のコールバックを /auth/callback で受けるように直してください。
      </Message>
      <Message author="br-cluster" to="オーケストレーター" initial="B" tone="agent" side="left" time="10:06">
        直しました。kustomize build も通っています。
      </Message>
      <Message author="オーケストレーター" initial="オ" tone="orchestrator" side="left" time="10:00">
        リポごとにエージェントを作って進めます。
      </Message>
      <Message author="オーケストレーター" to="br-cluster" initial="オ" tone="orchestrator" side="left" time="10:01">
        ingress のコールバックを /auth/callback で受けるように直してください。
      </Message>
      <Message author="br-cluster" initial="B" tone="agent" side="left" time="10:06">
        直しました。kustomize build も通っています。
      </Message>
      <Message author="あなた" to="br-cluster" initial="あ" tone="user" side="right" time="10:07">
        PR は下書きで作って
      </Message>
    </div>
  ),
};

// ws_msg で送れなかった文。吹き出しを危険の色で縁取り、下に理由を出す。送れた文と並べる
export const 送れなかった: StoryObj<typeof Message> = {
  render: () => (
    <div className="flex w-[780px] flex-col gap-4 bg-surface p-6">
      <Message author="br-cluster" to="オーケストレーター" initial="B" tone="agent" side="left" time="10:06">
        直しました。kustomize build も通っています。
      </Message>
      <Message
        author="br-cluster"
        to="zitadel-tf"
        initial="B"
        tone="agent"
        side="left"
        time="10:06"
        failure="入力が正しくありません: エージェントが送れる宛先は orchestrator だけです"
      >
        そちらも /auth/callback に合わせてください。
      </Message>
      <Message
        author="オーケストレーター"
        to="structure"
        initial="オ"
        tone="orchestrator"
        side="left"
        time="10:08"
        failure="いまの状態ではできません: 閉じているタスクです"
      >
        README の手順を直してください。
      </Message>
    </div>
  ),
};
