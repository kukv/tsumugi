// 画面の操作。シナリオはこれだけを使い、OS ごとの動かし方(windows.ts と macos.ts)を知らない。
// 要素は、画面の役割と見えている名前で指す。外から順に並べると「ダイアログ A の中のボタン B」になる
export type Role = "article" | "button" | "dialog" | "heading" | "list" | "navigation" | "region" | "textbox";
// name は完全一致。無ければ、名前を問わない
export type Part = { role: Role; name?: string };

const part = (role: Role) => (name?: string) => ({ role, name });
export const article = part("article");
export const button = part("button");
export const dialog = part("dialog");
export const heading = part("heading");
export const list = part("list");
export const navigation = part("navigation");
export const region = part("region");
export const textbox = part("textbox");

export type Screen = {
  // 見えて押せるようになるまで待って押す
  press(...at: Part[]): Promise<void>;
  // 欄の文を置き換え、欄を離れる(離れたときに決まる欄がある)。キー入力は使わない
  fill(text: string, ...at: Part[]): Promise<void>;
  see(...at: Part[]): Promise<void>;
  gone(...at: Part[]): Promise<void>;
  // 今ある、当たる要素の全部の文(欄は入っている値)。待たない。空白の入り方は OS で違うので除く
  read(...at: Part[]): Promise<string[]>;
};

export const squeeze = (text: string) => text.replace(/\s+/g, "");

export const describe = (at: Part[]) => at.map(({ role, name }) => `${role}「${name ?? ""}」`).join(" の中の ");
