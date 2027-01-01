import { createContext, useContext, type MouseEvent, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { useApp } from "../../app/AppProviders";
import { Prose } from "../../ui/Prose";
import { CodeBlock } from "./CodeBlock";

// 会話の本文の Markdown(GFM)。エージェントの文は空行を挟まずに行を分けるので、1 つの改行も改行にする。
// 生の HTML は描かない(rehype-raw を入れない)。リンクは http(s) だけを、アプリの画面でなく既定のブラウザで開く

function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

// http(s) だけを残す。ほか(javascript:、file:、相対パスなど)は空にして、リンクにしない
function urlTransform(url: string): string {
  return isWebUrl(url) ? url : "";
}

// リンクの中かどうか。リンクの中の画像をリンクにすると、リンクの中にリンクができてしまう
const InLink = createContext(false);

function WebLink({ href, children }: { href?: string; children: ReactNode }) {
  const { api } = useApp();
  if (!href) return <>{children}</>;
  const open = (e: MouseEvent) => {
    e.preventDefault();
    void api.openUrl(href);
  };
  return (
    <InLink.Provider value={true}>
      <a href={href} onClick={open}>
        {children}
      </a>
    </InLink.Provider>
  );
}

// 画像は読み込まない。外の URL を <img> にすると、開いただけで URL に入れた中身(エージェントが読んだコードなど)が
// 外へ送られてしまうため。開くかは人が決められるようリンクにする(リンクの中なら文字だけ)
function ImageLink({ src, alt }: { src?: string; alt?: string }) {
  const inLink = useContext(InLink);
  const label = alt || src || "";
  if (!src || inLink) return <span>{label}</span>;
  return <WebLink href={src}>{label}</WebLink>;
}

const components: Components = {
  a: ({ href, children }) => <WebLink href={href}>{children}</WebLink>,
  img: ({ src, alt }) => <ImageLink src={typeof src === "string" ? src : undefined} alt={alt} />,
  pre: ({ node, children }) => {
    const code = node?.children[0];
    if (code?.type !== "element") return <pre>{children}</pre>;
    const text = code.children.map((c) => (c.type === "text" ? c.value : "")).join("");
    const classes = code.properties.className;
    const language = Array.isArray(classes) ? String(classes[0]).replace(/^language-/, "") : "";
    return (
      <CodeBlock text={text.replace(/\n$/, "")} language={language}>
        {children}
      </CodeBlock>
    );
  },
  // チェックリストの印は読み取りだけ。名前が無いと読み上げで何の印か分からないので付ける
  input: ({ checked, type }) => (
    <input type={type} checked={checked} disabled aria-label={checked ? "完了" : "未完了"} />
  ),
};

// 図を描かないときは、言語を渡さず、どのコードブロックもコードのまま出す
const withoutDiagrams: Components = {
  ...components,
  pre: ({ node, children }) => {
    const code = node?.children[0];
    if (code?.type !== "element") return <pre>{children}</pre>;
    const text = code.children.map((c) => (c.type === "text" ? c.value : "")).join("");
    return (
      <CodeBlock text={text.replace(/\n$/, "")} language="">
        {children}
      </CodeBlock>
    );
  },
};

type Node = { type: string; align?: unknown; children?: Node[] };

// 欄の足りない行がある表では、足りない分を空の欄で埋めない(列の寄せを外すと、ある欄だけが出る)
function keepShortRows() {
  const visit = (node: Node) => {
    const rows = node.children ?? [];
    const columns = rows[0]?.children?.length ?? 0;
    if (node.type === "table" && rows.some((row) => (row.children?.length ?? 0) < columns)) node.align = undefined;
    rows.forEach(visit);
  };
  return visit;
}

// つないだ相手の会話の文を整える。図にはしない。部品でなく関数なので、呼んだ側が結果を持っておける
export function formatPeerMarkdown(source: string): ReactElement {
  return ReactMarkdown({
    remarkPlugins: [remarkGfm, remarkBreaks, keepShortRows],
    urlTransform,
    components: withoutDiagrams,
    children: source,
  });
}

export function Markdown({ source, className }: { source: string; className?: string }) {
  return (
    <Prose className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} urlTransform={urlTransform} components={components}>
        {source}
      </ReactMarkdown>
    </Prose>
  );
}
