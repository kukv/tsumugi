import type { Channel } from "./channel";

// 相手を確かめる前に受ける 1 通の長さと、溜める数の上限。握手の 1 通はどれも 1 KB に収まる。
const maxUnread = 4;
const maxHandshakeLength = 4096;

// Mailbox は Channel を、握手では 1 通ずつ待って読み、そのあとは届くたびに受けられるようにする。
// Channel の受け手は 1 つしか結べないので、握手から Wire へはこれごと渡す。
export class Mailbox {
  private unread: string[] = [];
  private waiting: ((text: string | undefined) => void) | undefined;
  private receiver: ((text: string) => void) | undefined;
  private readonly closers: (() => void)[] = [];
  private isClosed = false;

  constructor(private readonly channel: Channel) {
    channel.onMessage((text) => this.receive(text));
    channel.onClose(() => this.finish());
  }

  get closed(): boolean {
    return this.isClosed;
  }

  send(text: string): void {
    if (!this.isClosed) this.channel.send(text);
  }

  // 次の 1 通。閉じたら undefined。同時に 2 つ待たない。
  next(): Promise<string | undefined> {
    const text = this.unread.shift();
    if (text !== undefined) return Promise.resolve(text);
    if (this.isClosed) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }

  // これからは届くたびに receiver を呼ぶ。溜まっている分は先に渡す。
  take(receiver: (text: string) => void): void {
    this.receiver = receiver;
    for (const text of this.unread.splice(0)) if (!this.isClosed) receiver(text);
  }

  // 閉じたときに 1 回呼ぶ。もう閉じていれば、その場で呼ぶ。
  onClose(cb: () => void): void {
    if (this.isClosed) cb();
    else this.closers.push(cb);
  }

  close(): void {
    this.channel.close();
    this.finish();
  }

  private receive(text: string): void {
    if (this.isClosed) return;
    if (this.receiver !== undefined) {
      this.receiver(text);
      return;
    }
    if (text.length > maxHandshakeLength || this.unread.length >= maxUnread) {
      this.close();
      return;
    }
    const waiting = this.waiting;
    this.waiting = undefined;
    if (waiting !== undefined) waiting(text);
    else this.unread.push(text);
  }

  private finish(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.waiting?.(undefined);
    this.waiting = undefined;
    for (const cb of this.closers.splice(0)) cb();
  }
}
