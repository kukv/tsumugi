import { describe, expect, test } from "bun:test";
import type * as fspath from "../../domain/fspath/fspath";
import * as settings from "../../domain/settings/settings";
import * as fspathtest from "../../fspathtest/fspathtest";
import type { Dirs } from "./dirs";
import type { Importer } from "./importer";
import type { RemoteSwitch } from "./remote";
import type { Repository } from "./repository";
import { Service } from "./service";

// repository は Repository のインメモリ実装。保存がなければ未設定を返す。
class FakeRepository implements Repository {
  saved = new settings.Settings({ locations: undefined });
  ok = false;

  async load(): Promise<settings.Settings> {
    if (!this.ok) return new settings.Settings({ locations: undefined });
    return this.saved;
  }

  async save(s: settings.Settings): Promise<void> {
    this.saved = s;
    this.ok = true;
  }
}

// dirs は Dirs のフェイク。渡されたパスと、そのときまでに保存していたかを覚える。
class FakeDirs implements Dirs {
  readonly ensured: fspath.Abs[] = [];
  savedAlready = false;
  private readonly r: FakeRepository;
  private readonly err: Error | undefined;

  constructor(r: FakeRepository, err?: Error) {
    this.r = r;
    this.err = err;
  }

  async ensureDir(dir: fspath.Abs): Promise<void> {
    this.ensured.push(dir);
    this.savedAlready = this.r.ok;
    if (this.err !== undefined) throw this.err;
  }
}

// 置き場所のテストでは使わない。
const remote: RemoteSwitch = { enabled: async () => false, save: async () => {} };

function locations(): settings.Locations {
  return settings.newLocations([fspathtest.abs("/src")], fspathtest.abs("/w"));
}

// Importer のフェイク。呼ばれたときまでに保存していたかを覚える。
class FakeImporter implements Importer {
  readonly savedAt: boolean[] = [];
  private readonly r: FakeRepository;
  private readonly err: Error | undefined;

  constructor(r: FakeRepository, err?: Error) {
    this.r = r;
    this.err = err;
  }

  async importOnce(): Promise<void> {
    this.savedAt.push(this.r.ok);
    if (this.err !== undefined) throw this.err;
  }
}

describe("TestSaveLocationsEnsuresWorkspaceRoot", () => {
  const l = locations();

  test("作ってから保存し、そのあとで取り込む", async () => {
    const r = new FakeRepository();
    const d = new FakeDirs(r);
    const importer = new FakeImporter(r);
    await new Service({ r, d, importer, remote }).saveLocations(l);
    expect(d.ensured).toEqual([l.workspaceRoot]);
    expect(d.savedAlready).toBe(false);
    expect(r.saved.ready()).toBe(true);
    expect(importer.savedAt).toEqual([true]);
  });

  test("作れなければ、保存も取り込みもしない", async () => {
    const r = new FakeRepository();
    const importer = new FakeImporter(r);
    const fail = new Error("mkdir");
    await expect(new Service({ r, d: new FakeDirs(r, fail), importer, remote }).saveLocations(l)).rejects.toBe(fail);
    expect(r.ok).toBe(false);
    expect(importer.savedAt).toEqual([]);
  });

  test("取り込めなければ、置き場所は保存したまま投げる", async () => {
    const r = new FakeRepository();
    const fail = new Error("scan");
    await expect(
      new Service({ r, d: new FakeDirs(r), importer: new FakeImporter(r, fail), remote }).saveLocations(l),
    ).rejects.toBe(fail);
    expect(r.saved.locations).toEqual(l);
  });
});
