// コードブロックの図(mermaid と SVG)を、<img> で出せる SVG にする。
// 図は必ず <img> で出し、SVG を画面に直に埋め込まない。<img> の中の SVG は、スクリプトを動かさず、外の画像や CSS も
// 読み込まない(開いただけで中身が外へ送られない。Markdown.tsx の画像と同じ理由)

export type DiagramKind = "mermaid" | "svg";

// 言語の名前から図の種類を決める。図でなければ undefined
export function diagramKind(language: string, text: string): DiagramKind | undefined {
  switch (language.toLowerCase()) {
    case "mermaid":
      return "mermaid";
    case "svg":
      return "svg";
    // SVG を xml と書くことも多い
    case "xml":
      return /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/.test(text) ? "svg" : undefined;
    default:
      return undefined;
  }
}

// 図を SVG の文字で返す。描けなければ投げる
export async function drawDiagram(kind: DiagramKind, text: string): Promise<string> {
  return standaloneSvg(kind === "mermaid" ? await renderMermaid(text) : text);
}

// <img> に渡す data URL
export function svgUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

async function renderMermaid(text: string): Promise<string> {
  // 大きいので、図が出てきたときだけ読み込む
  const { default: mermaid } = await import("mermaid");
  // 線に載る字の地は図の地と同じ色で塗られるので、図を置く bg-ground の色に合わせる
  const background = getComputedStyle(document.documentElement).getPropertyValue("--color-ground").trim();
  mermaid.initialize({ theme: "dark", themeVariables: background ? { background } : {} });
  return (await mermaid.render("mermaid", text)).svg;
}

function standaloneSvg(text: string): string {
  // <img> の SVG には xmlns が要るが、HTML に埋め込む形で書かれた SVG には無い
  const source = text.trim().replace(/<svg(?![^>]*\sxmlns=)/, '<svg xmlns="http://www.w3.org/2000/svg"');
  const doc = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg" || doc.querySelector("parsererror")) throw new Error("SVG を読めません");
  // 大きさが無いか割合だと <img> の大きさが決まらないので、viewBox の大きさにする
  const [, , width, height] = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/);
  const fixed = (name: string) => /^[\d.]+(px)?$/.test(root.getAttribute(name) ?? "");
  if (width && height && !(fixed("width") && fixed("height"))) {
    root.setAttribute("width", width);
    root.setAttribute("height", height);
  }
  return new XMLSerializer().serializeToString(doc);
}
