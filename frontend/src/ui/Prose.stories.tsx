import type { Meta, StoryObj } from "@storybook/react-vite";
import { Prose } from "./Prose";

const meta: Meta<typeof Prose> = { title: "ui/Prose", component: Prose };
export default meta;

// Markdown を描いたあとの素の要素に付ける形。見出し、段落、箇条書き、引用、コード、表、区切り線
export const 要素: StoryObj<typeof Prose> = {
  render: () => (
    <div className="w-[620px] p-6 text-sm leading-relaxed">
      <Prose>
        <h2>結果</h2>
        <p>
          両方のリポで <code>/auth/callback</code> に揃えました。<a href="https://example.com">PR</a> を見てください。
        </p>
        <ul>
          <li>
            <strong>br-cluster</strong>: ingress を直した
          </li>
          <li>zitadel-tf: redirect_uris を直した</li>
        </ul>
        <blockquote>
          <p>push はまだしていません。</p>
        </blockquote>
        <pre>
          <code>{'redirect_uris = ["https://auth.example.com/callback"]'}</code>
        </pre>
        <table>
          <thead>
            <tr>
              <th>リポ</th>
              <th>状態</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>br-cluster</td>
              <td>済み</td>
            </tr>
          </tbody>
        </table>
        <hr />
        <p>以上です。</p>
      </Prose>
    </div>
  ),
};
