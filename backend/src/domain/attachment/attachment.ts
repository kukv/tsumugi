// 利用者がメッセージに添付したファイル。中身は持たず、アプリの置き場所に置いたコピーのパスで指す。
import { ConflictError, quote, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { newUUIDv7, parseUUID } from "../id";
import { toLower } from "../strings";

// 1 回のメッセージに付けられる数と、1 つの大きさ(バイト)の上限。
const maxCount = 10;
const maxSize = 20 * 1024 * 1024;

// 画像をそのまま claude に渡せる上限。base64 にしたあとの大きさ(バイト)と、縦横のピクセル数。
// API が断る画像を会話に入れると、そのあとのやり取りまで失敗しうるので、超えるものはパスだけを渡す。
const maxInlineBytes = 5 * 1024 * 1024;
const maxInlinePixels = 8000;
// 1 回のメッセージで画像そのものを渡す、base64 にした大きさの合計の上限。API は 1 回の要求が 32MB を超えると断る。
const maxInlineTotal = 20 * 1024 * 1024;

// 名前の長さの上限(コードポイント)。UTF-8 でもファイル名の上限(255 バイト)に収まる。
const maxNameLength = 60;
// これより長い拡張子は、拡張子とみなさない(コードポイント。点を含む)。
const maxExtLength = 12;

// ID と Name のコンストラクタはクラスの外から呼べないので、モジュールの中の生成だけをここで受け取る
let createID: (value: string) => ID;
let createName: (value: string) => Name;

export class ID {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    createID = (value) => new ID(value);
  }

  toString(): string {
    return this.value;
  }

  equals(other: ID): boolean {
    return this.value === other.value;
  }
}

// UUIDv7 の ID を採番する。
export function newID(): ID {
  return createID(newUUIDv7());
}

export function parseID(raw: string): ID {
  try {
    return createID(parseUUID(raw));
  } catch (cause) {
    throw new ValidationError(`添付の ID ${quote(raw)} が正しくありません`, { cause });
  }
}

// Name はコピーのファイル名。どの OS でもそのままファイル名に使える形だけを持つ。
export class Name {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    createName = (value) => new Name(value);
  }

  toString(): string {
    return this.value;
  }

  equals(other: Name): boolean {
    return this.value === other.value;
  }
}

// Windows でファイル名に使えない文字と、表示を乱す文字(制御文字、書式の文字、行と段落の区切り)。
const unusable = /[<>:"|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
// Windows が拡張子を付けても装置として扱う名前。
const reserved = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/;

// newName は元のファイル名を、そのままファイル名に使える名前にする。利用者には直せない(貼り付けた画像など)ので、断らずに整える。
// パスの区切りより前と使えない文字を落とし、長ければ拡張子を残して詰める。何も残らなければ "file"。
export function newName(raw: string): Name {
  const last = raw.split(/[/\\]/).at(-1) ?? "";
  // Windows は末尾の点と空白を黙って落とすので、先に落とす。"." と ".." もここで空になる
  const usable = trimEnd(last.replace(unusable, "")).replace(/^ +/, "");
  let name = trimEnd(shorten(usable));
  if (name === "") name = "file";
  return createName(reserved.test(toLower(name)) ? `_${name}` : name);
}

function trimEnd(s: string): string {
  return s.replace(/[. ]+$/, "");
}

function shorten(s: string): string {
  const rs = [...s];
  if (rs.length <= maxNameLength) return s;
  const dot = rs.lastIndexOf(".");
  const ext = dot > 0 && rs.length - dot <= maxExtLength ? rs.slice(dot) : [];
  return [...rs.slice(0, maxNameLength - ext.length), ...ext].join("");
}

// Media は画像の種類(中身から決める)。画像でないか、claude に見せられない種類なら ""。
export type Media = "" | "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export const mediaOther: Media = "";
export const mediaPNG: Media = "image/png";
export const mediaJPEG: Media = "image/jpeg";
export const mediaGIF: Media = "image/gif";
export const mediaWebP: Media = "image/webp";

export function parseMedia(raw: string): Media {
  switch (raw) {
    case mediaOther:
    case mediaPNG:
    case mediaJPEG:
    case mediaGIF:
    case mediaWebP:
      return raw;
  }
  throw new ValidationError(`添付の種類 ${quote(raw)} が正しくありません`);
}

export function isMediaImage(m: Media): boolean {
  return m !== mediaOther;
}

// Picture は画像の種類と、縦横のピクセル数。
export type Picture = {
  readonly media: Media;
  readonly width: number;
  readonly height: number;
};

// canInline は size バイトの画像 p を、claude にそのまま渡せるかを返す。
export function canInline(p: Picture, size: number): boolean {
  return (
    isMediaImage(p.media) &&
    encodedSize(size) <= maxInlineBytes &&
    p.width <= maxInlinePixels &&
    p.height <= maxInlinePixels
  );
}

// encodedSize は size バイトを base64 にした大きさ。
function encodedSize(size: number): number {
  return Math.ceil(size / 3) * 4;
}

export type AttachmentInit = {
  readonly id: ID;
  readonly name: Name;
  readonly path: fspath.Abs;
  readonly size: number;
  readonly media: Media;
  readonly inline: boolean;
};

// Attachment は添付 1 つ。
export class Attachment {
  readonly id: ID;
  readonly name: Name;
  readonly path: fspath.Abs; // アプリの置き場所に置いたコピー
  readonly size: number; // バイト
  readonly media: Media;
  readonly inline: boolean; // 画像そのものを claude に渡すか(canInline)

  constructor(init: AttachmentInit) {
    this.id = init.id;
    this.name = init.name;
    this.path = init.path;
    this.size = init.size;
    this.media = init.media;
    this.inline = init.inline;
  }

  isImage(): boolean {
    return isMediaImage(this.media);
  }
}

// requireSize は 1 つの大きさが上限までかを確かめる。
export function requireSize(name: Name, size: number): void {
  if (size > maxSize) {
    throw new ValidationError(`${quote(name.toString())} は大きすぎます。添付できるのは 1 つ 20MB までです`);
  }
}

// requireCount は 1 回のメッセージに付ける数が上限までかを確かめる。
export function requireCount(ids: readonly ID[]): void {
  if (ids.length > maxCount) {
    throw new ConflictError(`添付できるのは ${maxCount} 個までです`);
  }
}

// inlined は files のうち、画像そのものを claude に渡すものを返す。合計の上限に収まらない画像は除く(パスだけを渡す)。
export function inlined(files: readonly Attachment[]): Attachment[] {
  let total = 0;
  return files.filter((f) => {
    const size = encodedSize(f.size);
    if (!f.inline || total + size > maxInlineTotal) return false;
    total += size;
    return true;
  });
}

// withPaths は本文 text に、添付の名前とコピーのパスの一覧を足した、claude に渡す文を返す。添付が無ければ text のまま。
export function withPaths(text: string, files: readonly Attachment[]): string {
  if (files.length === 0) return text;
  const lines = files.map((f) => `- ${f.name.toString()}: ${f.path.toString()}`);
  return joinText(text, ["添付ファイル:", ...lines].join("\n"));
}

// withNames は本文 text に、添付の名前だけを足した文を返す(中身を渡さない相手への知らせ)。添付が無ければ text のまま。
export function withNames(text: string, files: readonly Attachment[]): string {
  if (files.length === 0) return text;
  return joinText(text, `添付ファイル: ${files.map((f) => f.name.toString()).join("、")}`);
}

function joinText(text: string, tail: string): string {
  return text === "" ? tail : `${text}\n\n${tail}`;
}
