import { describe, expect, test } from "bun:test";
import { quote, ValidationError } from "../errors";
import * as outcome from "./outcome";

describe("TestParseOriginURL", () => {
  const tests: [string, string, string, string][] = [
    ["https://github.com/kukv/tsumugi.git", "github.com", "kukv", "tsumugi"],
    ["https://github.com/kukv/tsumugi", "github.com", "kukv", "tsumugi"],
    ["git@github.com:kukv/tsumugi.git", "github.com", "kukv", "tsumugi"],
    ["ssh://git@ghe.example.com/team/api", "ghe.example.com", "team", "api"],
    ["ssh://git@ghe.example.com:2222/team/api.git", "ghe.example.com", "team", "api"],
    ["https://gitlab.com/group/sub/api.git", "gitlab.com", "group/sub", "api"],
    ["git@gitlab.com:group/sub/api.git", "gitlab.com", "group/sub", "api"],
    ["https://github.com/kukv/tsumugi.git/\n", "github.com", "kukv", "tsumugi"],
  ];
  for (const [raw, host, owner, name] of tests) {
    test(quote(raw), () => {
      expect(outcome.parseOriginURL(raw)).toEqual({ host, owner, name });
    });
  }
});

const rejected = [
  "",
  "/local/path",
  "../sibling",
  "file:///local/path",
  "https://github.com/kukv",
  "https://github.com/",
  "git@github.com:tsumugi.git",
  "https://github.com/kukv/.git",
];

describe("TestParseOriginURLRejects", () => {
  for (const raw of rejected) {
    test(quote(raw), () => {
      expect(() => outcome.parseOriginURL(raw)).toThrow(ValidationError);
      expect(() => outcome.parseOriginURL(raw)).toThrow(
        `入力が正しくありません: origin の URL の形が分かりません: ${quote(raw)}`,
      );
    });
  }
});

describe("TestRemote", () => {
  const tests: [outcome.Remote, boolean, string][] = [
    [outcome.newRemote("github.com", "kukv", "tsumugi", true), true, "github.com/kukv/tsumugi"],
    [outcome.newRemote("ghe.example.com", "team", "api", true), true, "ghe.example.com/team/api"],
    [outcome.newRemote("gitlab.com", "group/sub", "api", false), false, "gitlab.com/group/sub/api"],
  ];
  for (const [remote, gitHub, slug] of tests) {
    test(slug, () => {
      expect(remote.isGitHub()).toBe(gitHub);
      expect(remote.slug()).toBe(slug);
    });
  }
});

describe("TestPresence", () => {
  const tests: [outcome.Presence, boolean, boolean, boolean][] = [
    [outcome.presenceAbsent, true, false, false],
    [outcome.presencePresent, false, true, false],
    [outcome.presenceNotHosted, false, false, true],
  ];
  for (const [p, absent, present, notHosted] of tests) {
    test(quote(p), () => {
      expect([outcome.isAbsent(p), outcome.isPresent(p), outcome.isNotHosted(p)]).toEqual([absent, present, notHosted]);
    });
  }
});

// Go の net/url.Parse と同じ結果になることを確かめる(期待する値は Go で流した結果)。
describe("url.Parse と同じ扱い", () => {
  const parsed: [string, string, string, string][] = [
    ["HTTPS://GitHub.com/Kukv/x/../y", "GitHub.com", "Kukv/x/..", "y"],
    ["https://github.com/a%20b/c?d=1#e", "github.com", "a b", "c"],
    ["https://u:p@ss@[::1]:80/a/b", "::1", "a", "b"],
    ["//github.com/a/b?x=://", "github.com", "a", "b"],
  ];
  for (const [raw, host, owner, name] of parsed) {
    test(quote(raw), () => {
      expect(outcome.parseOriginURL(raw)).toEqual({ host, owner, name });
    });
  }
  const unreadable = [
    "https://git hub.com/a/b",
    "https://github.com:x/a/b",
    "https://github.com/a/%zz",
    "https://github.com/a/b#%",
    "https://github.com/a/\x7f",
    "://github.com/a/b",
    "1://github.com/a/b",
  ];
  for (const raw of unreadable) {
    test(quote(raw), () => {
      expect(() => outcome.parseOriginURL(raw)).toThrow(
        `入力が正しくありません: origin の URL を読めません: ${quote(raw)}`,
      );
    });
  }
});
