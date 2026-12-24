// UUID の解釈・文字列化・UUIDv7 の採番・採番時刻(Go の github.com/google/uuid のうち使う分)。
// agent.ID と task.ID が使う。失敗を ValidationError にして投げるのは、文を決める各パッケージの側。
import { quote } from "./errors";

const hexDigit = /^[0-9a-fA-F]{2}$/;

// 16 進の 32 文字を正規の小文字の 36 文字にする。
function canonical(hex32: string): string {
  const h = hex32.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function invalid(raw: string): Error {
  return new Error(`UUID の形が正しくありません: ${quote(raw)}`);
}

// Go の uuid.Parse と同じ書き方を受け付け、正規の小文字の 36 文字にして返す。
// 受け付けるのは xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx、その前に urn:uuid:(大文字小文字を問わない)を付けたもの、
// {} で囲んだもの、ハイフンの無い 16 進の 32 文字。大文字の 16 進も受け付ける。版と変種は確かめない。
// 正しくなければ Error を投げる(ドメインエラーではない。各パッケージが ValidationError に包む)。
export function parseUUID(raw: string): string {
  // Go は長さをバイトで数え、ASCII 以外のバイトはどの位置でも通らない。先に落として長さを UTF-16 で数えてよくする
  if (/[^\x00-\x7f]/.test(raw)) throw invalid(raw);
  let s = raw;
  switch (s.length) {
    case 36:
      break;
    case 36 + 9:
      if (s.slice(0, 9).toLowerCase() !== "urn:uuid:") throw invalid(raw);
      s = s.slice(9);
      break;
    case 36 + 2:
      // Go と同じく、前後の 1 文字が { と } かは確かめない
      s = s.slice(1, 37);
      break;
    case 32:
      for (let i = 0; i < 32; i += 2) {
        if (!hexDigit.test(s.slice(i, i + 2))) throw invalid(raw);
      }
      return canonical(s);
    default:
      throw invalid(raw);
  }
  if (s[8] !== "-" || s[13] !== "-" || s[18] !== "-" || s[23] !== "-") throw invalid(raw);
  const hex32 = s.slice(0, 8) + s.slice(9, 13) + s.slice(14, 18) + s.slice(19, 23) + s.slice(24, 36);
  for (let i = 0; i < 32; i += 2) {
    if (!hexDigit.test(hex32.slice(i, i + 2))) throw invalid(raw);
  }
  return canonical(hex32);
}

// UUIDv7 を採番する。先頭の 48 ビットが now の UNIX ミリ秒、続く 4 ビットが版の 7、
// 2 ビットが変種の 10、残りは乱数。
// Go(google/uuid)は版の後の 12 ビットにミリ秒より細かい時刻と連番を入れて採番順に並ぶようにするが、
// ここでは乱数にする。ID の並び順に頼るところが無く、now を渡したときに時刻がずれないようにするため。
export function newUUIDv7(now: Date = new Date()): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  const ms = now.getTime();
  // 48 ビットはビット演算(32 ビット)に収まらないので、上の 16 ビットと下の 32 ビットに分ける
  const high = Math.floor(ms / 2 ** 32);
  const low = ms % 2 ** 32;
  b[0] = (high >>> 8) & 0xff;
  b[1] = high & 0xff;
  b[2] = (low >>> 24) & 0xff;
  b[3] = (low >>> 16) & 0xff;
  b[4] = (low >>> 8) & 0xff;
  b[5] = low & 0xff;
  b[6] = 0x70 | ((b[6] ?? 0) & 0x0f);
  b[8] = 0x80 | ((b[8] ?? 0) & 0x3f);
  return canonical(Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""));
}

// UUIDv7 に入っている採番の時刻(ミリ秒まで)を返す。uuid は parseUUID を通った正規の形であること。
// Go の uuid.Time は版ごとに読み方を変えるが、使うのは UUIDv7 だけなので v7 の読み方だけにする。
export function uuidV7Time(uuid: string): Date {
  const hex = uuid.slice(0, 8) + uuid.slice(9, 13);
  return new Date(Number.parseInt(hex, 16));
}
