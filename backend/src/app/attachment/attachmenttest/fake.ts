// app/attachment のテスト用のフェイク。テストを持たない補助。
import type * as agent from "../../../domain/agent/agent";
import * as attachment from "../../../domain/attachment/attachment";
import { NotFoundError } from "../../../domain/errors";
import type * as fspath from "../../../domain/fspath/fspath";
import type { Content, Store as AttachmentStore } from "../service";

// Store はメモリの中の置き場所。名前が .png で終わるものを、そのまま渡せる画像とみなす。
export class Store implements AttachmentStore {
  private readonly root: fspath.Abs;
  private readonly files = new Map<string, Content>();

  constructor(root: fspath.Abs) {
    this.root = root;
  }

  private key(owner: agent.ID, id: attachment.ID): string {
    return `${owner.toString()}/${id.toString()}`;
  }

  async save(
    owner: agent.ID,
    id: attachment.ID,
    name: attachment.Name,
    data: Uint8Array,
  ): Promise<attachment.Attachment> {
    const image = name.toString().endsWith(".png");
    const file = new attachment.Attachment({
      id,
      name,
      path: this.root.join(owner.toString(), id.toString(), name.toString()),
      size: data.byteLength,
      media: image ? attachment.mediaPNG : attachment.mediaOther,
      inline: image,
    });
    this.files.set(this.key(owner, id), { file, data });
    return file;
  }

  async find(owner: agent.ID, id: attachment.ID): Promise<attachment.Attachment> {
    return (await this.read(owner, id)).file;
  }

  async read(owner: agent.ID, id: attachment.ID): Promise<Content> {
    const got = this.files.get(this.key(owner, id));
    if (got === undefined) throw new NotFoundError(`attachment ${id.toString()}`);
    return got;
  }

  async remove(owner: agent.ID, id: attachment.ID): Promise<void> {
    this.files.delete(this.key(owner, id));
  }

  // count は残っている添付の数を返す。
  count(): number {
    return this.files.size;
  }
}
