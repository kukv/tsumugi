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

const toolCache = fspathtest.path("/c/agent-tools");

describe("sandboxSettings", () => {
  test("固定の値、通信を許す先、キャッシュのあとに範囲の書ける所、塞ぐ所、ソケットが入る", () => {
    const got = sandboxSettings(scope, {
      toolCache,
      sockets: ["/tmp/agent.sock"],
      secrets: ["/s/remote"],
      linux: false,
    });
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
        allowWrite: [toolCache, fspathtest.path("/r/a/.git/worktrees/lead")],
        denyWrite: [fspathtest.path("/r/a/.git/HEAD"), fspathtest.path("/w/b"), "/s/remote"],
        denyRead: ["/s/remote"],
      },
    });
  });

  test("鍵が別の道から見える場所は、読ませない場所にだけ足す", () => {
    const got = sandboxSettings(scope, { toolCache, sockets: [], secrets: ["/s"], hidden: ["/m/s"], linux: true });
    expect(got.filesystem?.denyRead).toEqual(["/s", "/m/s"]);
    expect(got.filesystem?.denyWrite).not.toContain("/m/s");
  });

  test("ソケットが無ければ allowUnixSockets を入れない。allowAllUnixSockets はどちらでも入れない", () => {
    const without = sandboxSettings(scope, { toolCache, sockets: [], secrets: [], linux: false });
    expect(Object.hasOwn(without.network ?? {}, "allowUnixSockets")).toBe(false);
    expect(Object.hasOwn(without.network ?? {}, "allowAllUnixSockets")).toBe(false);
    const withSock = sandboxSettings(scope, { toolCache, sockets: ["/a.sock"], secrets: [], linux: false });
    expect(Object.hasOwn(withSock.network ?? {}, "allowAllUnixSockets")).toBe(false);
  });
});

test("本体の commondir と rebase-merge を塞ぐ。Linux では、先に置いた commondir だけにする", () => {
  const commonDirs = [fspathtest.abs("/r/a/.git")];
  const denied = (linux: boolean, commondirs: string[] = []) =>
    sandboxSettings({ ...scope, commonDirs }, { toolCache, sockets: [], secrets: [], linux, commondirs }).filesystem
      ?.denyWrite;
  expect(denied(false)).toContain(fspathtest.path("/r/a/.git/commondir"));
  expect(denied(false)).toContain(fspathtest.path("/r/a/.git/rebase-merge"));
  expect(denied(true)).not.toContain(fspathtest.path("/r/a/.git/commondir"));
  expect(denied(true, ["/r/a/.git/commondir"])).toContain("/r/a/.git/commondir");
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
