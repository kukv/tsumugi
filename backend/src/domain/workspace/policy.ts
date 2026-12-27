// ワークスペースの方針(リードとエージェントの指示の後ろに足す文面)。
import * as agent from "../agent/agent";
import type { Maybe } from "../maybe";
import { trimSpace } from "../strings";

// 方針ファイルの名前。ワークスペースのディレクトリの直下に置く。
export const fileName = "tsumugi.md";

// 方針ファイルが無いときに使い、「方針を開く」で書く雛形(厳しめ)。
export const strictTemplate = `# ワークスペースの方針

このファイルの「## リード」と「## エージェント」の節が、それぞれの役割の指示の後ろに足されます。
書き換えた内容は、動いているリードとエージェントには効きません。アプリを起動し直したあと、リードとエージェントが次に動き出したときから効きます。

## リード

- 要件に少しでも関わる点があれば、エージェントの spec を通す前に利用者に上げてください。
- 扱うリポが 1 つで、ほかに関わるリポが無ければ、自分で最後まで進めてかまいません。
- それ以外で、直しながら何度も試す作業や、複数のファイルにまたがる変更はエージェントに任せてください。

## エージェント

- 約束(API の形、名前、設定の値)を変えたくなったときは、実装の前にリードに上げてください。
- 範囲が広がりそうなときは、実装の前にリードに上げてください。
- 案を決めきれないときは、実装の前にリードに上げてください。
`;

// 編集する方針。text は改行を \n にそろえたファイル全体。ファイルが無ければ exists は false、text は雛形。
export type Draft = { readonly text: string; readonly exists: boolean };

export function draft(file: Maybe<string>): Draft {
  return { text: lf(file.ok ? file.value : strictTemplate), exists: file.ok };
}

// base から編集した text を保存するときに、ファイルに書く中身を返す。
// 今の方針が base とも text とも違えば(編集のあいだにほかで変更されていれば){ ok: false }。
// 画面の欄は改行を \n にそろえるので、file が \r\n を使っていれば \r\n に戻す。
export function rewrite(file: Maybe<string>, base: string, text: string): Maybe<string> {
  const now = draft(file).text;
  const next = lf(text);
  if (now !== lf(base) && now !== next) {
    return { ok: false };
  }
  const crlf = file.ok && file.value.includes("\r\n");
  return { ok: true, value: crlf ? next.replaceAll("\n", "\r\n") : next };
}

function lf(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

// 役割の節の本文を返す。file が無ければ雛形の、あればファイルの節を使う(ファイルがあれば雛形は使わない)。
// 節は「## リード」か「## エージェント」だけの行から、次の「## 」で始まる行の前まで。見出しも節の終わりも、行の前後の空白を落として見る。
// 見出しの行は含めず、節の前後の空白を落とす。
// 節が無ければ ""。改行は \r\n でも \n とみなす。
export function section(file: Maybe<string>, role: agent.Role): string {
  const text = file.ok ? file.value : strictTemplate;
  const heading = agent.isLead(role) ? "## リード" : "## エージェント";
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => trimSpace(l) === heading);
  if (start < 0) {
    return "";
  }
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (trimSpace(l).startsWith("## ")) {
      break;
    }
    body.push(l);
  }
  return trimSpace(body.join("\n"));
}
