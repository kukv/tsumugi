// エージェントがいま動かしているもの(サブエージェントと、シェルなどのプロセス)。

// job はシェルなどのプロセス。
export type Kind = "subagent" | "job";

export type Activity = {
  // 同じエージェントの中で重ならない値。
  readonly id: string;
  readonly kind: Kind;
  // 何をしているかの短い文。
  readonly description: string;
  // サブエージェントなら種類(Explore など)、シェルならコマンド。分からなければ undefined。
  readonly detail: string | undefined;
  // 終わるのを待たずに、裏で動かしているか。
  readonly background: boolean;
};
