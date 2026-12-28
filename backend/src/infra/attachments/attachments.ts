// 添付したファイルのコピーの置き場所。<root>/<エージェントの ID>/<添付の ID>/<名前> に置く。
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type * as appattachment from "../../app/attachment/service";
import type * as apptask from "../../app/task/service";
import type * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import { NotFoundError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { message } from "../proc/proc";
import { readPicture } from "./image";

// 会話の記録と同じく、ほかの利用者からは読めないようにする。
const dirPerm = 0o700;
const filePerm = 0o600;

// Attachments は root の下にコピーを置く。
export class Attachments implements appattachment.Store, apptask.AttachmentDeleter {
  private readonly root: fspath.Abs;

  constructor(root: fspath.Abs) {
    this.root = root;
  }

  // dir はエージェントの添付を全部入れるディレクトリ(まだ無いこともある)。
  dir(owner: agent.ID): fspath.Abs {
    return this.root.join(owner.toString());
  }

  // save は中身を書く。途中で失敗したら、書きかけを消してから投げる。
  async save(
    owner: agent.ID,
    id: attachment.ID,
    name: attachment.Name,
    data: Uint8Array,
    signal?: AbortSignal,
  ): Promise<attachment.Attachment> {
    signal?.throwIfAborted();
    const dir = this.dir(owner).join(id.toString());
    const file = dir.join(name.toString());
    try {
      await mkdir(dir.toString(), { recursive: true, mode: dirPerm });
      await writeFile(file.toString(), data, { mode: filePerm, ...(signal === undefined ? {} : { signal }) });
    } catch (e) {
      await rm(dir.toString(), { recursive: true, force: true }).catch((err: unknown) =>
        console.error("書きかけの添付を消せません", { dir: dir.toString(), err: message(err) }),
      );
      if (signal?.aborted) throw signal.reason;
      throw new Error(`添付を保存できません: ${message(e)}`, { cause: e });
    }
    return toAttachment(id, name, file, data);
  }

  // find は置いた添付を、中身を読み直して返す。無ければ NotFoundError。
  async find(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<attachment.Attachment> {
    return (await this.read(owner, id, signal)).file;
  }

  // read は添付と中身を返す。無ければ NotFoundError。
  async read(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<appattachment.Content> {
    signal?.throwIfAborted();
    const dir = this.dir(owner).join(id.toString());
    try {
      const [entry] = await readdir(dir.toString());
      if (entry === undefined) throw new NotFoundError(`attachment ${id.toString()}`);
      const file = dir.join(entry);
      const data = await readFile(file.toString(), signal === undefined ? {} : { signal });
      return { file: toAttachment(id, attachment.newName(entry), file, data), data };
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (e instanceof NotFoundError) throw e;
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        throw new NotFoundError(`attachment ${id.toString()}`, { cause: e });
      }
      throw new Error(`添付を読めません: ${message(e)}`, { cause: e });
    }
  }

  // remove は添付を 1 つ消す。無くても投げない。
  async remove(owner: agent.ID, id: attachment.ID, signal?: AbortSignal): Promise<void> {
    await removeDir(this.dir(owner).join(id.toString()), signal);
  }

  // delete はエージェントの添付を全部消す。無くても投げない。
  async delete(owner: agent.ID, signal?: AbortSignal): Promise<void> {
    await removeDir(this.dir(owner), signal);
  }
}

async function removeDir(dir: fspath.Abs, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  try {
    await rm(dir.toString(), { recursive: true, force: true });
  } catch (e) {
    throw new Error(`添付を消せません: ${message(e)}`, { cause: e });
  }
}

function toAttachment(
  id: attachment.ID,
  name: attachment.Name,
  path: fspath.Abs,
  data: Uint8Array,
): attachment.Attachment {
  const pic = readPicture(data);
  return new attachment.Attachment({
    id,
    name,
    path,
    size: data.byteLength,
    media: pic !== undefined ? pic.media : attachment.mediaOther,
    inline: pic !== undefined && attachment.canInline(pic, data.byteLength),
  });
}
