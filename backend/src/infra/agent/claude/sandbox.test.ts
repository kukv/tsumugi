import { describe, expect, test } from "bun:test";
import path from "node:path";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import * as fspathtest from "../../../fspathtest/fspathtest";
import { sandboxSettings } from "./sandbox";

const home = fspathtest.path("/Users/me");
const at = (...p: string[]) => path.join(home, ...p);

const scope: sandbox.Scope = {
  allowWrite: [fspathtest.abs("/r/a/.git/worktrees/lead")],
  denyWrite: [fspathtest.abs("/r/a/.git/HEAD"), fspathtest.abs("/w/b")],
  denyRead: [fspathtest.abs("/support/remote")],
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
  test("固定の値、通信を許す先、キャッシュのあとに範囲の書ける所、書きと読みを塞ぐ所、ソケットが入る。allowRead は渡さない", () => {
    const got = sandboxSettings(scope, { home, env: {}, sockets: ["/tmp/agent.sock"] });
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
        denyWrite: [fspathtest.path("/r/a/.git/HEAD"), fspathtest.path("/w/b")],
        denyRead: [fspathtest.path("/support/remote")],
      },
    });
  });

  test("キャッシュの置き場を環境変数で変えていればそちらを使い、空なら既定のまま", () => {
    const got = sandboxSettings(
      { allowWrite: [], denyWrite: [], denyRead: [] },
      {
        home,
        env: { npm_config_cache: "/c/npm", BUN_INSTALL_CACHE_DIR: "/c/bun", MISE_CACHE_DIR: "", HOME: "/other" },
        sockets: [],
      },
    );
    const want = defaultCaches();
    want[0] = "/c/npm";
    want[1] = "/c/bun";
    expect(got.filesystem?.allowWrite).toEqual(want);
    expect(got.filesystem?.denyWrite).toEqual([]);
  });

  test("npm のキャッシュは大文字の NPM_CONFIG_CACHE も読み、両方あれば小文字を使う", () => {
    const empty = { allowWrite: [], denyWrite: [], denyRead: [] };
    const upper = sandboxSettings(empty, { home, env: { NPM_CONFIG_CACHE: "/c/up" }, sockets: [] });
    expect(upper.filesystem?.allowWrite?.[0]).toBe("/c/up");
    const both = sandboxSettings(empty, {
      home,
      env: { NPM_CONFIG_CACHE: "/c/up", npm_config_cache: "/c/low" },
      sockets: [],
    });
    expect(both.filesystem?.allowWrite?.[0]).toBe("/c/low");
  });

  test("mise の道具を入れる場所は開けない", () => {
    const got = sandboxSettings(scope, { home, env: {}, sockets: [] });
    expect(got.filesystem?.allowWrite).not.toContain(at(".local", "share", "mise"));
  });

  test("ソケットが無ければ allowUnixSockets を入れない。allowAllUnixSockets はどちらでも入れない", () => {
    const without = sandboxSettings(scope, { home, env: {}, sockets: [] });
    expect(Object.hasOwn(without.network ?? {}, "allowUnixSockets")).toBe(false);
    expect(Object.hasOwn(without.network ?? {}, "allowAllUnixSockets")).toBe(false);
    const withSock = sandboxSettings(scope, { home, env: {}, sockets: ["/a.sock"] });
    expect(Object.hasOwn(withSock.network ?? {}, "allowAllUnixSockets")).toBe(false);
  });
});
