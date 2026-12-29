import { describe, expect, spyOn, test } from "bun:test";
import type * as fspath from "../../domain/fspath/fspath";
import * as settings from "../../domain/settings/settings";
import * as fspathtest from "../../fspathtest/fspathtest";
import type { Dirs } from "./dirs";
import type { Importer } from "./importer";
import type { RemoteRepository, Repository } from "./repository";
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

// RemoteRepository のインメモリ実装。err があれば load も save も投げる。
class FakeRemote implements RemoteRepository {
  on = false;
  private readonly err: Error | undefined;

  constructor(err?: Error) {
    this.err = err;
  }

  async load(): Promise<boolean> {
    if (this.err !== undefined) throw this.err;
    return this.on;
  }

  async save(on: boolean): Promise<void> {
    if (this.err !== undefined) throw this.err;
    this.on = on;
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
    await new Service({ r, remote: new FakeRemote(), d, importer }).saveLocations(l);
    expect(d.ensured).toEqual([l.workspaceRoot]);
    expect(d.savedAlready).toBe(false);
    expect(r.saved.ready()).toBe(true);
    expect(importer.savedAt).toEqual([true]);
  });

  test("作れなければ、保存も取り込みもしない", async () => {
    const r = new FakeRepository();
    const importer = new FakeImporter(r);
    const fail = new Error("mkdir");
    await expect(
      new Service({ r, remote: new FakeRemote(), d: new FakeDirs(r, fail), importer }).saveLocations(l),
    ).rejects.toBe(fail);
    expect(r.ok).toBe(false);
    expect(importer.savedAt).toEqual([]);
  });

  test("取り込めなければ、置き場所は保存したまま投げる", async () => {
    const r = new FakeRepository();
    const fail = new Error("scan");
    await expect(
      new Service({
        r,
        remote: new FakeRemote(),
        d: new FakeDirs(r),
        importer: new FakeImporter(r, fail),
      }).saveLocations(l),
    ).rejects.toBe(fail);
    expect(r.saved.locations).toEqual(l);
  });
});

function withRemote(remote: RemoteRepository): Service {
  const r = new FakeRepository();
  return new Service({ r, remote, d: new FakeDirs(r), importer: new FakeImporter(r) });
}

describe("remoteEnabled", () => {
  test("保存した値を返す", async () => {
    const service = withRemote(new FakeRemote());
    await service.setRemote(true);
    expect(await service.remoteEnabled()).toBe(true);
    await service.setRemote(false);
    expect(await service.remoteEnabled()).toBe(false);
  });

  test("読めなければ、ログに残してオフにする", async () => {
    const service = withRemote(new FakeRemote(new Error("remote.json が壊れています: x")));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await service.remoteEnabled()).toBe(false);
      expect(warn).toHaveBeenCalledWith("リモート接続の設定を読めないので、オフにします", {
        err: "remote.json が壊れています: x",
      });
    } finally {
      warn.mockRestore();
    }
  });
});

test("setRemote は保存の失敗をそのまま投げる", async () => {
  const fail = new Error("disk full");
  await expect(withRemote(new FakeRemote(fail)).setRemote(true)).rejects.toBe(fail);
});
