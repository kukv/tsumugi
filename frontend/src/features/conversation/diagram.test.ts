import { expect, test } from "vitest";
import { diagramKind, diagramUrl } from "./diagram";

test.each([
  ["mermaid", "flowchart LR", "mermaid"],
  ["svg", "<svg/>", "svg"],
  ["xml", '<?xml version="1.0"?>\n<svg viewBox="0 0 1 1"/>', "svg"],
  ["xml", "<project><svg/></project>", undefined],
  ["html", "<svg/>", undefined],
  ["", "<svg/>", undefined],
])("図の種類: %s の %s", (language, text, want) => {
  expect(diagramKind(language, text)).toBe(want);
});

async function root(text: string) {
  const url = await diagramUrl("svg", text);
  const svg = decodeURIComponent(url.slice(url.indexOf(",") + 1));
  return new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
}

test("<img> で出せるよう、無い xmlns と大きさを足す", async () => {
  const el = await root('<svg width="100%" viewBox="0 0 40 20"><rect/></svg>');
  expect(el.namespaceURI).toBe("http://www.w3.org/2000/svg");
  expect([el.getAttribute("width"), el.getAttribute("height")]).toEqual(["40", "20"]);
});

test("書かれた大きさは変えない", async () => {
  const el = await root('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40px" viewBox="0 0 40 20"/>');
  expect([el.getAttribute("width"), el.getAttribute("height")]).toEqual(["80", "40px"]);
});

test.each(["<svg><g></svg>", "ただの文"])("SVG として読めなければ投げる: %s", async (text) => {
  await expect(diagramUrl("svg", text)).rejects.toThrow("SVG を読めません");
});
