// 溜め置きの配達。起動して、書き直しの続きと溜まっているメッセージを、届く順に送る。
import { errorText } from "../../domain/errors";
import * as timeline from "../../domain/timeline/timeline";
import type { Process } from "./cli";
import type { Deps } from "./deps";
import type { Journal } from "./journal";
import { noticeOf, type StatusOf } from "./notice";
import * as recover from "./recover";
import type { Runner } from "./runner";

// Courier はエージェント 1 体に、溜まっているメッセージを流す。どのメソッドも op を持って呼ぶ(中で mu を取る)。
export class Courier {
  private readonly deps: Deps;
  private readonly statusOf: StatusOf;
  private readonly journal: Journal;
  private readonly runner: Runner;

  constructor(deps: Deps, statusOf: StatusOf, journal: Journal, runner: Runner) {
    this.deps = deps;
    this.statusOf = statusOf;
    this.journal = journal;
    this.runner = runner;
  }

  // startAndFlush は動いていなければ起動し、溜まっている分を先頭から流して 1 件ごとに溜め置きから外す。op を持って呼ぶ
  // (op.run は呼ばず、中で send を通して mu を取る)。
  // 起動したときに書き直しがまだ済んでいなければ、溜め置きより先に、取り消しの知らせと残っている発言を送る(resume)。
  // 送れなかったら、残りを溜めたまま投げる。セッションの記録が消えていたと分かっていれば、先に始め直す用意をする。
  async startAndFlush(signal?: AbortSignal): Promise<Process> {
    const { id } = this.journal;
    await this.requeueLost(signal);
    const { t, a } = await this.journal.find(signal);
    const { p, resumption } = await this.runner.ensureStarted(t, a, undefined, signal);
    if (resumption !== undefined) await this.resume(p, resumption, "", signal);
    const queued = await this.deps.outbox.list(id, signal);
    for (const ev of queued) {
      await this.send(p, ev);
      await this.deps.outbox.drop(id, 1, signal);
    }
    return p;
  }

  // requeueLost は、セッションの記録が消えていたなら、始め直す用意をする。op を持って呼ぶ。本体は recover.ts。
  requeueLost(signal?: AbortSignal): Promise<void> {
    return recover.requeueLost(this.deps, this.statusOf, this.journal, this.runner, signal);
  }

  // resume は、書き直しの戻り先から起動したばかりの p に、溜め置きを整理してから、取り消しの知らせ、
  // 残っている発言と溜め置き(記録の順)、残りの溜め置きを送る。freshID は初めて送る発言の ID(無ければ "")。
  // op を持って呼ぶ。失敗したら p を止めてから投げる(動いたままだと、次の送信で残りが送られない)。
  async resume(p: Process, r: timeline.Resumption, freshID: string, signal?: AbortSignal): Promise<void> {
    const { id } = this.journal;
    try {
      const evs = await this.deps.timeline.list(id, signal);
      const queue = [...timeline.settle(evs, await this.deps.outbox.list(id, signal)).keep];
      await this.deps.outbox.replace(id, queue, signal);
      const { t, a } = await this.journal.find(signal);

      const post = (ev: timeline.MessageEvent) => this.send(p, ev, freshID);
      for (const notice of noticeOf(this.deps, this.statusOf, t, a, r.dropped, queue)) await post(notice);
      // 溜め置きの先頭から last までを送る。last を省けば全部
      const flush = async (last?: timeline.MessageEvent) => {
        for (let q = queue.shift(); q !== undefined; q = queue.shift()) {
          await post(q);
          await this.deps.outbox.drop(id, 1, signal);
          if (last !== undefined && timeline.sameMessage(last, q)) return;
        }
      };
      for (const ev of r.resend) {
        if (queue.some((q) => timeline.sameMessage(q, ev))) await flush(ev);
        else await post(ev);
      }
      await flush();
    } catch (err) {
      await this.runner.stop();
      throw err;
    }
  }

  // send は、知らせ、送り直す発言、溜め置きの文を 1 件送る。freshID は初めて送る発言の ID(無ければ "")。op を持って呼ぶ。
  // 会話に出ない知らせ(書き直しの知らせと、始め直しの要約)なら、それだけに答えた文を画面から外せるよう、送る前に ID を記録する。
  // 記録できなくても送る(答えた文が画面に出るだけ)。
  private async send(p: Process, ev: timeline.MessageEvent, freshID = ""): Promise<void> {
    const notice = timeline.isUnseenNotice(ev);
    if (notice) {
      const sent: timeline.NoticeSentEvent = { kind: "notice_sent", at: this.deps.now(), messageID: ev.messageID };
      try {
        await this.journal.record(sent);
      } catch (err) {
        console.error("会話に出ない知らせを送ることを保存できません", {
          agent: this.journal.id.toString(),
          err: errorText(err),
        });
      }
    }
    await this.runner.advance();
    await this.runner.submit(p, ev, notice || ev.messageID === freshID ? ev.messageID : undefined);
  }
}
