import { createContext, useContext } from "react";
import { Prose } from "../../ui/Prose";
import { formatMarkdown } from "../conversation/Markdown";
import { Formatter } from "./formatter";

export const newFormatter = () => new Formatter((source) => formatMarkdown(source, false));

export const FormatterContext = createContext<Formatter | undefined>(undefined);

// 相手の会話の本文の Markdown。図にはせず、時間がかかりすぎる文は書いたまま出す
export function RemoteMarkdown({ source, className }: { source: string; className?: string }) {
  const formatter = useContext(FormatterContext);
  if (!formatter) throw new Error("FormatterContext がありません");
  const formatted = formatter.format(source);
  return (
    <Prose className={className}>{formatted ?? <p className="wrap-anywhere whitespace-pre-wrap">{source}</p>}</Prose>
  );
}
