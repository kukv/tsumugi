import { type Api, errorMessage } from "../../api/client";
import type { DraftFile, Drafts } from "./drafts";

// 1 回に付けられる数と、1 つの大きさの上限。判定の正本はバックエンドで、ここでは読み込む前に断るために見る
const maxCount = 10;
const maxSize = 20 * 1024 * 1024;

// 貼り付けた文字を添付にする長さ。どちらかに届いたら添付にする
const longLines = 20;
const longChars = 2000;

let nextKey = 1;

// 貼り付けかドロップの中身から、ファイルとフォルダを分ける(フォルダは中身を読めない)
export function filesOf(data: DataTransfer): { files: File[]; folders: boolean } {
  const items = Array.from(data.items ?? []).filter((i) => i.kind === "file");
  if (items.length === 0) return { files: Array.from(data.files), folders: false };
  const plain = items.filter((i) => !i.webkitGetAsEntry?.()?.isDirectory);
  return {
    files: plain.map((i) => i.getAsFile()).filter((f): f is File => f !== null),
    folders: plain.length < items.length,
  };
}

// 貼り付けを添付にするか。Office などは文字と一緒に、その見た目の画像も入れるので、書式つきの文字があれば文字として貼る。
// Finder でコピーしたファイルは、名前だけの文字が付いてくる
export function pastesFiles(data: DataTransfer): boolean {
  const { files, folders } = filesOf(data);
  if (files.length === 0 && !folders) return false;
  return data.getData("text/plain") === "" || data.getData("text/html") === "";
}

// 貼り付けた文字を添付にするか。上限まで付いていて足せなければ、文字のまま貼る
export function pastesLongText(text: string, attached: DraftFile[]): boolean {
  if (attached.length >= maxCount) return false;
  // 末尾の改行は行に数えない
  const lines = text.replace(/\r?\n$/, "").split("\n").length;
  return lines >= longLines || text.length >= longChars;
}

// 付いている添付と重ならない名前
function pastedName(attached: DraftFile[]): string {
  const names = new Set(attached.map((f) => f.name));
  let name = "貼り付けたテキスト.txt";
  for (let n = 2; names.has(name); n++) name = `貼り付けたテキスト ${n}.txt`;
  return name;
}

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // data:<種類>;base64,<中身> の中身だけにする
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// ファイルを書きかけに付け、コピーを置く。付けられなかった理由は onProblem に渡す。
// 会話を移っても続くよう、部品の state ではなく drafts に入れる
export async function attach(
  api: Api,
  drafts: Drafts,
  agentId: string,
  files: File[],
  onProblem: (message: string) => void,
): Promise<void> {
  const small = files.filter((f) => f.size <= maxSize);
  const big = files.find((f) => f.size > maxSize);
  const accepted = small.slice(0, maxCount - drafts.files(agentId).length);
  if (big) onProblem(`${big.name} は大きすぎます。添付できるのは 1 つ 20MB までです`);
  else if (accepted.length < small.length) onProblem(`添付できるのは ${maxCount} 個までです`);

  const added = accepted.map((file) => ({ file, key: String(nextKey++) }));
  drafts.addFiles(
    agentId,
    added.map(({ file, key }) => ({ key, name: file.name, view: null })),
  );
  // 大きなファイルをまとめてメモリに載せないよう、1 つずつ置く
  for (const { file, key } of added) {
    if (!drafts.files(agentId).some((f) => f.key === key)) continue;
    let data: string;
    try {
      data = await base64(file);
    } catch {
      drafts.removeFile(agentId, key);
      onProblem(`${file.name} を読み込めません`);
      continue;
    }
    try {
      const view = await api.addAttachment(agentId, file.name, data);
      // 置いているあいだに外していたら、置いたコピーを消す
      if (!drafts.placeFile(agentId, key, view)) discard(api, agentId, view.id);
    } catch (e) {
      drafts.removeFile(agentId, key);
      onProblem(errorMessage(e));
    }
  }
}

// 貼り付けた長い文字を、テキストファイルにして付ける。付けられなければ、文字を失わないよう書きかけの文の後ろに入れる
export function attachText(
  api: Api,
  drafts: Drafts,
  agentId: string,
  text: string,
  onProblem: (message: string) => void,
): Promise<void> {
  const file = new File([text], pastedName(drafts.files(agentId)), { type: "text/plain" });
  return attach(api, drafts, agentId, [file], (message) => {
    const written = drafts.get(agentId);
    drafts.set(agentId, written === "" ? text : `${written}\n${text}`);
    onProblem(message);
  });
}

// 送る前に外した添付のコピーを消す。残ってもタスクの終了で消えるので、失敗は知らせない
export function discard(api: Api, agentId: string, attachmentId: string): void {
  api.removeAttachment(agentId, attachmentId).catch(() => {});
}
