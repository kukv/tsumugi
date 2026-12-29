import { Check, Code, Copy, Download, Workflow } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useApp } from "../../app/AppProviders";
import { showErrorNotice, showNotice } from "../../app/notice";
import { cx } from "../../ui/cx";
import { IconButton } from "../../ui/IconButton";
import { type DiagramKind, diagramKind, drawDiagram, svgUrl } from "./diagram";

type Props = {
  text: string;
  // ``` の後ろに書かれた言語。無ければ ""
  language: string;
  // 描いたコード(code の要素)
  children: ReactNode;
};

// 会話の本文のコードブロック。右上のボタンで中身をコピーできる。mermaid と SVG は図で出し、コードに切り替えられる。
// SVG はファイルに保存できる
export function CodeBlock({ text, language, children }: Props) {
  const kind = diagramKind(language, text);
  const diagram = useDiagram(kind, text);
  const [showCode, setShowCode] = useState(false);
  const drawn = diagram.svg !== "" && !diagram.failed;

  return (
    <div className="group/code relative">
      {drawn && !showCode ? (
        <div className={cx("rounded-control p-3", kind === "svg" ? "bg-paper" : "bg-ground")}>
          <img
            src={svgUrl(diagram.svg)}
            alt={kind === "svg" ? "SVG の図" : "mermaid の図"}
            className="mx-auto block h-auto max-w-full"
            onError={diagram.fail}
          />
        </div>
      ) : (
        <pre>{children}</pre>
      )}
      {diagram.failed && <p className="mt-1 text-2xs text-danger">図を表示できません。</p>}
      {/* 中身に重なるので、触れたときとキーボードで移ったときだけ見せる */}
      <div className="absolute top-1 right-1 flex rounded-control bg-surface-3 opacity-0 group-focus-within/code:opacity-100 group-hover/code:opacity-100">
        {drawn && (
          <IconButton
            label={showCode ? "図を表示" : "コードを表示"}
            title={showCode ? "図を表示" : "コードを表示"}
            icon={
              showCode ? (
                <Workflow aria-hidden="true" className="size-3.5" />
              ) : (
                <Code aria-hidden="true" className="size-3.5" />
              )
            }
            onClick={() => setShowCode(!showCode)}
          />
        )}
        {drawn && kind === "svg" && <DownloadButton svg={diagram.svg} />}
        <CopyButton text={text} />
      </div>
    </div>
  );
}

// 図の SVG。描き終わるまで svg は ""
function useDiagram(kind: DiagramKind | undefined, text: string) {
  const [state, setState] = useState({ svg: "", failed: false });
  useEffect(() => {
    if (!kind) return;
    let stale = false;
    drawDiagram(kind, text).then(
      (svg) => !stale && setState({ svg, failed: false }),
      () => !stale && setState({ svg: "", failed: true }),
    );
    return () => {
      stale = true;
    };
  }, [kind, text]);
  return { ...state, fail: () => setState({ svg: "", failed: true }) };
}

function DownloadButton({ svg }: { svg: string }) {
  const { api } = useApp();
  return (
    <IconButton
      label="ダウンロード"
      title="ダウンロード"
      icon={<Download aria-hidden="true" className="size-3.5" />}
      onClick={() => {
        api.saveSvg(svg).then((name) => {
          // 取り消したら知らせない
          if (name) showNotice(`${name} を保存しました。`);
        }, showErrorNotice);
      }}
    />
  );
}

// text をクリップボードに置くボタン。置いたら少しのあいだ「コピー済み」にする
export function CopyButton({ text }: { text: string }) {
  const { api } = useApp();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = copied ? "コピー済み" : "コピー";
  return (
    <IconButton
      label={label}
      title={label}
      icon={
        copied ? <Check aria-hidden="true" className="size-3.5" /> : <Copy aria-hidden="true" className="size-3.5" />
      }
      onClick={() => {
        api.copyText(text).then(() => setCopied(true), showErrorNotice);
      }}
    />
  );
}
