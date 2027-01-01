import { describe, expect, spyOn, test } from "bun:test";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as settings from "../../domain/settings/settings";
import * as fspathtest from "../../fspathtest/fspathtest";
import type { Dirs } from "./dirs";
import type { Importer } from "./importer";
import type { RemoteSwitch } from "./remoteswitch";
import type { RemoteRepository, Repository } from "./repository";
import { type Deps, Service } from "./service";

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

// RemoteSwitch のフェイク。呼ばれた順を log に残し、動いているかを持つ。
class FakeSwitch implements RemoteSwitch {
  readonly log: string[];
  running = false;

  constructor(log: string[] = []) {
    this.log = log;
  }

  start(): void {
    this.running = true;
    this.log.push("start");
  }

  stop(): void {
    this.running = false;
    this.log.push("stop");
  }

  isOn(): boolean {
    return this.running;
  }
}

// save を gate が開くまで待たせる RemoteRepository。呼ばれた順を log に残す。
class GatedRemote extends FakeRemote {
  readonly log: string[];
  private readonly gates: PromiseWithResolvers<void>[] = [];
  private readonly arrived: PromiseWithResolvers<void>[] = [];

  constructor(log: string[]) {
    super();
    this.log = log;
  }

  override async save(on: boolean): Promise<void> {
    const gate = Promise.withResolvers<void>();
    this.gates.push(gate);
    this.log.push(`save ${on}`);
    this.arrived.shift()?.resolve();
    await gate.promise;
    await super.save(on);
  }

  // 次の save が呼ばれるまで待つ。
  nextSave(): Promise<void> {
    if (this.gates.length > 0) return Promise.resolve();
    const a = Promise.withResolvers<void>();
    this.arrived.push(a);
    return a.promise;
  }

  async finish(): Promise<void> {
    await this.nextSave();
    this.gates.shift()?.resolve();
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

const sonnet = new model.Model({ id: model.newID("sonnet"), name: "Sonnet", efforts: ["low"] });

// AI の設定を保存するときに使うもの。stopped は止めた AI、check はオンにする AI の確かめ。
function ai(
  stopped: model.AI[] = [],
  check: (ai: model.AI) => Promise<void> = async () => {},
): Pick<Deps, "models" | "checker" | "stopper" | "sweepClosed"> {
  return {
    checker: { check },
    models: { last: async () => [sonnet] },
    sweepClosed: async () => {},
    stopper: {
      stopAI: async (x) => {
        stopped.push(x);
      },
    },
  };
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
    await new Service({
      r,
      remote: new FakeRemote(),
      remoteSwitch: new FakeSwitch(),
      d,
      importer,
      ...ai(),
    }).saveLocations(l);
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
      new Service({
        r,
        remote: new FakeRemote(),
        remoteSwitch: new FakeSwitch(),
        d: new FakeDirs(r, fail),
        importer,
        ...ai(),
      }).saveLocations(l),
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
        remoteSwitch: new FakeSwitch(),
        d: new FakeDirs(r),
        importer: new FakeImporter(r, fail),
        ...ai(),
      }).saveLocations(l),
    ).rejects.toBe(fail);
    expect(r.saved.locations).toEqual(l);
  });
});

function withRemote(remote: RemoteRepository, remoteSwitch: RemoteSwitch = new FakeSwitch()): Service {
  const r = new FakeRepository();
  return new Service({ r, remote, remoteSwitch, d: new FakeDirs(r), importer: new FakeImporter(r), ...ai() });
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

describe("setRemote", () => {
  const gated = () => {
    const log: string[] = [];
    const remote = new GatedRemote(log);
    const sw = new FakeSwitch(log);
    return { log, remote, sw, service: withRemote(remote, sw) };
  };

  test("オンは保存してから始める", async () => {
    const { log, remote, service } = gated();
    const on = service.setRemote(true);
    await remote.nextSave();
    expect(log).toEqual(["save true"]);
    await remote.finish();
    await on;
    expect(log).toEqual(["save true", "start"]);
  });

  test("オフは保存を待たずに止め、そのあと保存する", async () => {
    const { log, remote, service } = gated();
    const off = service.setRemote(false);
    expect(log).toEqual(["stop"]);
    await remote.finish();
    await off;
    expect(log).toEqual(["stop", "save false"]);
  });

  test("オンの保存に失敗したら、始めずに投げる", async () => {
    const sw = new FakeSwitch();
    const fail = new Error("disk full");
    await expect(withRemote(new FakeRemote(fail), sw).setRemote(true)).rejects.toBe(fail);
    expect(sw.log).toEqual([]);
  });

  test("オフの保存に失敗しても、止まったまま投げる", async () => {
    const sw = new FakeSwitch();
    sw.running = true;
    const fail = new Error("disk full");
    await expect(withRemote(new FakeRemote(fail), sw).setRemote(false)).rejects.toBe(fail);
    expect(sw.log).toEqual(["stop"]);
    expect(sw.running).toBe(false);
  });

  test("オンの保存を待つ間にオフにしたら、始めずに、オフで保存する", async () => {
    const { log, remote, sw, service } = gated();
    const on = service.setRemote(true);
    await remote.nextSave();
    const off = service.setRemote(false);
    expect(log).toEqual(["save true", "stop"]);
    await remote.finish();
    await remote.finish();
    await Promise.all([on, off]);
    expect(log).toEqual(["save true", "stop", "save false"]);
    expect(sw.running).toBe(false);
    expect(await service.remoteEnabled()).toBe(false);
  });

  test("オン、オフ、オンと続けたら、最後のオンだけが始める", async () => {
    const { log, remote, sw, service } = gated();
    const all = [service.setRemote(true), service.setRemote(false), service.setRemote(true)];
    await remote.finish();
    await remote.finish();
    await remote.finish();
    await Promise.all(all);
    expect(log).toEqual(["stop", "save true", "save false", "save true", "start"]);
    expect(sw.running).toBe(true);
    expect(await service.remoteEnabled()).toBe(true);
  });
});

describe("saveAI", () => {
  const def = settings.defaultAISettings;
  const both = settings.newAISettings({ ...def, openai: { ...def.openai, enabled: true } });
  const setup = (check?: (ai: model.AI) => Promise<void>) => {
    const r = new FakeRepository();
    const stopped: model.AI[] = [];
    const service = new Service({
      r,
      remote: new FakeRemote(),
      remoteSwitch: new FakeSwitch(),
      d: new FakeDirs(r),
      importer: new FakeImporter(r),
      ...ai(stopped, check),
    });
    return { r, stopped, service };
  };

  test("AI の設定だけを変え、モデルが対応しないエフォートは既定に戻す", async () => {
    const { r, stopped, service } = setup();
    await service.saveLocations(locations());
    const choice = (effort: model.Effort) => new model.Choice({ ai: "claude", model: sonnet.id, effort });
    await service.saveAI(settings.newAISettings({ ...def, lead: choice("max"), agent: choice("low") }));
    expect(r.saved.locations).toEqual(locations());
    expect(r.saved.ai).toEqual(settings.newAISettings({ ...def, lead: choice(""), agent: choice("low") }));
    expect(stopped).toEqual([]);
  });

  test("新しくオンにした AI だけを確かめ、確かめてから保存する", async () => {
    const checked: string[] = [];
    const { r, service } = setup(async (x) => {
      checked.push(`${x}(${r.ok ? "保存のあと" : "保存の前"})`);
    });
    await service.saveAI(both);
    expect(checked).toEqual(["openai(保存の前)"]);
    expect(r.saved.ai).toEqual(both);
  });

  test("オンにした AI が使えなければ、保存しない", async () => {
    const err = new ConflictError("Codex にログインしていません");
    const { r, service } = setup(() => Promise.reject(err));
    await expect(service.saveAI(both)).rejects.toBe(err);
    expect(r.ok).toBe(false);
  });

  test("もうオンの AI は、使えなくなっていても、ほかの設定を変えられる", async () => {
    const { r, service } = setup(() => Promise.reject(new ConflictError("Codex にログインしていません")));
    await r.save(new settings.Settings({ locations: undefined, ai: both }));
    const next = settings.newAISettings({ ...both, threshold: 50 });
    await service.saveAI(next);
    expect(r.saved.ai).toEqual(next);
  });

  test("オフにした AI の会話だけを止める", async () => {
    const { r, stopped, service } = setup();
    await r.save(new settings.Settings({ locations: undefined, ai: both }));
    await service.saveAI(def);
    expect(stopped).toEqual(["openai"]);
    expect(r.saved.ai).toEqual(def);
  });
});

describe("saveKeepClosed", () => {
  test("ほかの設定を変えずに保存してから、はみ出したものを消す", async () => {
    const r = new FakeRepository();
    await r.save(new settings.Settings({ locations: locations() }));
    const seen: number[] = [];
    const s = new Service({
      r,
      remote: new FakeRemote(),
      remoteSwitch: new FakeSwitch(),
      d: new FakeDirs(r),
      importer: new FakeImporter(r),
      ...ai(),
      sweepClosed: async () => {
        seen.push(r.saved.keepClosed);
      },
    });
    await s.saveKeepClosed(2);
    expect(r.saved).toEqual(new settings.Settings({ locations: locations(), keepClosed: 2 }));
    expect(seen).toEqual([2]);
  });
});
