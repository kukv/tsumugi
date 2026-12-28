import { describe, expect, test } from "bun:test";
import path from "node:path";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import * as fspathtest from "../../../fspathtest/fspathtest";
import { identityAgents, sandboxSettings } from "./sandbox";

const home = fspathtest.path("/Users/me");
const at = (...p: string[]) => path.join(home, ...p);

const scope: sandbox.Scope = {
  allowWrite: [fspathtest.abs("/r/a/.git/worktrees/lead")],
  denyWrite: [fspathtest.abs("/r/a/.git/HEAD"), fspathtest.abs("/w/b")],
};

const defaultCaches = () => [
  at(".npm"),
  at(".bun", "install", "cache"),
  at("Library", "pnpm", "store"),
  at("Library", "Caches", "pnpm"),
  at("Library", "Caches", "Yarn"),
  at(".yarn", "berry"),
  at("Library", "Caches", "mise"),
];

describe("sandboxSettings", () => {
  test("固定の値、通信を許す先、キャッシュのあとに範囲の書ける所、塞ぐ所、ソケットが入る", () => {
    const got = sandboxSettings(scope, { home, env: {}, sockets: ["/tmp/agent.sock"], secrets: ["/s/remote"] });
    expect(got).toEqual({
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      enableWeakerNetworkIsolation: true,
      network: {
        allowedDomains: [
          "github.com",
          "api.github.com",
          "*.githubusercontent.com",
          "registry.npmjs.org",
          "registry.yarnpkg.com",
          "repo.yarnpkg.com",
          "mise-versions.jdx.dev",
        ],
        allowUnixSockets: ["/tmp/agent.sock"],
      },
      filesystem: {
        allowWrite: [...defaultCaches(), fspathtest.path("/r/a/.git/worktrees/lead")],
        denyWrite: [fspathtest.path("/r/a/.git/HEAD"), fspathtest.path("/w/b"), "/s/remote"],
        denyRead: ["/s/remote"],
      },
    });
  });

  test("キャッシュの置き場を環境変数で変えていればそちらを使い、空なら既定のまま", () => {
    const got = sandboxSettings(
      { allowWrite: [], denyWrite: [] },
      {
        home,
        env: { npm_config_cache: "/c/npm", BUN_INSTALL_CACHE_DIR: "/c/bun", MISE_CACHE_DIR: "", HOME: "/other" },
        sockets: [],
        secrets: [],
      },
    );
    const want = defaultCaches();
    want[0] = "/c/npm";
    want[1] = "/c/bun";
    expect(got.filesystem?.allowWrite).toEqual(want);
    expect(got.filesystem?.denyWrite).toEqual([]);
  });

  test("npm のキャッシュは大文字の NPM_CONFIG_CACHE も読み、両方あれば小文字を使う", () => {
    const empty = { allowWrite: [], denyWrite: [] };
    const upper = sandboxSettings(empty, { home, env: { NPM_CONFIG_CACHE: "/c/up" }, sockets: [], secrets: [] });
    expect(upper.filesystem?.allowWrite?.[0]).toBe("/c/up");
    const both = sandboxSettings(empty, {
      home,
      env: { NPM_CONFIG_CACHE: "/c/up", npm_config_cache: "/c/low" },
      sockets: [],
      secrets: [],
    });
    expect(both.filesystem?.allowWrite?.[0]).toBe("/c/low");
  });

  test("mise の道具を入れる場所は開けない", () => {
    const got = sandboxSettings(scope, { home, env: {}, sockets: [], secrets: [] });
    expect(got.filesystem?.allowWrite).not.toContain(at(".local", "share", "mise"));
  });

  test("ソケットが無ければ allowUnixSockets を入れない。allowAllUnixSockets はどちらでも入れない", () => {
    const without = sandboxSettings(scope, { home, env: {}, sockets: [], secrets: [] });
    expect(Object.hasOwn(without.network ?? {}, "allowUnixSockets")).toBe(false);
    expect(Object.hasOwn(without.network ?? {}, "allowAllUnixSockets")).toBe(false);
    const withSock = sandboxSettings(scope, { home, env: {}, sockets: ["/a.sock"], secrets: [] });
    expect(Object.hasOwn(withSock.network ?? {}, "allowAllUnixSockets")).toBe(false);
  });
});

describe("identityAgents", () => {
  test("~ で始まるパスは home を展開する", () => {
    const out = "host github.com\nidentityagent ~/Library/x/agent.sock\nport 22\n";
    expect(identityAgents(out, home)).toEqual([at("Library", "x", "agent.sock")]);
  });

  test("引用符を外し、絶対パスはそのまま", () => {
    expect(identityAgents('identityagent "/Users/me/My Agent/agent.sock"\n', home)).toEqual([
      "/Users/me/My Agent/agent.sock",
    ]);
  });

  test("none と SSH_AUTH_SOCK は捨てる", () => {
    expect(identityAgents("identityagent none\nidentityagent SSH_AUTH_SOCK\n", home)).toEqual([]);
  });

  test("identityagent の行が無ければ空", () => {
    expect(identityAgents("host github.com\nidentitiesonly no\n", home)).toEqual([]);
    expect(identityAgents("", home)).toEqual([]);
  });

  test("CRLF の行と、名前の大文字も読む", () => {
    expect(identityAgents("IdentityAgent /tmp/a.sock\r\nport 22\r\n", home)).toEqual(["/tmp/a.sock"]);
  });
});
