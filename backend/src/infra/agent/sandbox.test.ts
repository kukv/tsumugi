import { describe, expect, test } from "bun:test";
import path from "node:path";
import * as fspathtest from "../../fspathtest/fspathtest";
import { identityAgents } from "./sandbox";

const home = fspathtest.path("/Users/me");
const at = (...p: string[]) => path.join(home, ...p);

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
