// 手元の画面でだけできる操作(フォルダ選びのダイアログと、URL やファイルを開くこと)。
// Electrobun に触れるものは Deps の関数で受ける(main/ で electrobun を import してよいのは electrobun.ts と index.ts だけ)。
import { ConflictError, quote, ValidationError } from "../domain/errors";
import type * as fspath from "../domain/fspath/fspath";
import * as workspace from "../domain/workspace/workspace";
import type { ApiErrorBody } from "../rpc/schema";
import { type DesktopHandlers, wrapper } from "./rpc";

// Deps は手元の画面の操作が使うもの。
// preparePolicy はワークスペースの方針ファイルを(無ければ雛形で)用意し、そのパスを返す。
// pickFolder はフォルダを選ぶダイアログを出し、選んだパスを返す(取り消したら空の配列)。
// openExternal は URL を既定のブラウザで開き、開けたかを返す。
// openPath はファイルを既定のアプリで開き、開けたかを返す。
export type Deps = {
  readonly preparePolicy: (name: workspace.Name) => Promise<fspath.Abs>;
  readonly pickFolder: () => Promise<string[]>;
  readonly openExternal: (url: string) => boolean;
  readonly openPath: (path: string) => boolean;
};

// openUrl が開いてよい URL の種類。
const openableProtocols = ["http:", "https:"];

export class Desktop {
  private readonly d: Deps;

  constructor(d: Deps) {
    this.d = d;
  }

  // openPolicy はワークスペースの方針ファイルを既定のアプリで開く。ファイルが無ければ雛形を書いてから開く。
  // 開けなければ ConflictError。
  async openPolicy(name: string): Promise<void> {
    const n = workspace.newName(name);
    const p = await this.d.preparePolicy(n);
    if (!this.d.openPath(p.toString())) throw new ConflictError("方針ファイルを開けません");
  }

  // pickFolder はフォルダを選ぶダイアログを出し、選んだフォルダの絶対パスを返す。取り消したら空。
  async pickFolder(): Promise<string> {
    const picked = await this.d.pickFolder();
    return picked[0] ?? "";
  }

  // openUrl は url を既定のブラウザで開く。http と https のほかは、ほかのアプリやファイルを開けるので断る。
  async openUrl(url: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (cause) {
      throw new ValidationError(`URL ${quote(url)} が正しくありません`, { cause });
    }
    if (!openableProtocols.includes(parsed.protocol)) {
      throw new ValidationError(`URL ${quote(url)} は開けません。http か https だけを開けます`);
    }
    // 確かめた URL と開く URL を同じにするため、読んだ結果を渡す
    if (!this.d.openExternal(parsed.href)) {
      throw new Error(`URL ${quote(url)} を開けませんでした`);
    }
  }
}

// desktopHandlers は desktop のメソッドを要求の受け手にする。marshal と closing は wrapper と同じ。
export function desktopHandlers(
  desktop: Desktop,
  marshal: (e: unknown) => Promise<ApiErrorBody>,
  closing?: () => boolean,
): DesktopHandlers {
  const wrap = wrapper(marshal, closing);
  return {
    openPolicy: wrap((p) => desktop.openPolicy(p.name)),
    pickFolder: wrap(() => desktop.pickFolder()),
    openUrl: wrap((p) => desktop.openUrl(p.url)),
  };
}
