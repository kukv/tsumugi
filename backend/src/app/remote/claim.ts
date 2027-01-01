// 相手からの 1 通について、返事の打ち切りと記録の直前の確かめが取り合う状態。
export class Claim {
  // rereading は、前に残ったか分からなかった記録を読み直している間
  private state: "open" | "rereading" | "admitted" | "expired" = "open";

  get expired(): boolean {
    return this.state === "expired";
  }

  // 記録に進んだか
  get admitted(): boolean {
    return this.state === "admitted";
  }

  // admit は記録してよいことを取る。打ち切りが先なら false。
  admit(): boolean {
    if (this.expired) return false;
    this.state = "admitted";
    return true;
  }

  // expire は打ち切り、相手への答えを返す。busy は、このあとも記録しないときだけ。
  expire(): "busy" | "uncertain" {
    switch (this.state) {
      case "open":
      case "expired":
        this.state = "expired";
        return "busy";
      case "rereading":
        this.state = "expired";
        return "uncertain";
      case "admitted":
        return "uncertain";
      default:
        return this.state satisfies never;
    }
  }

  // reread は、前の記録があるかを find で読み直す。記録に無いと分かるまでは、残っているかもしれない。
  async reread(find: () => Promise<boolean>): Promise<boolean> {
    if (this.state === "open") this.state = "rereading";
    const found = await find();
    if (!found && this.state === "rereading") this.state = "open";
    return found;
  }
}
