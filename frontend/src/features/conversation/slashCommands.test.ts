import { describe, expect, it } from "vitest";
import { sampleCommands } from "../../testing/samples";
import { firstLine, matchCommands, slashQuery } from "./slashCommands";

const names = (query: string) => matchCommands(sampleCommands, query).map((c) => c.name);

describe("slashQuery", () => {
  it("先頭の / の後ろを返す", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/bra")).toBe("bra");
  });

  it("空白や改行があるか、先頭が / でなければ null", () => {
    for (const text of ["/bra x", "/bra\n", "a/b", ""]) {
      expect(slashQuery(text)).toBeNull();
    }
  });
});

describe("matchCommands", () => {
  it("名前の : の後ろの先頭一致は、説明の一致より前に出る。大文字小文字は区別しない", () => {
    expect(names("brain")).toEqual(["superpowers:brainstorming", "review"]);
    expect(names("BRAIN")).toEqual(["superpowers:brainstorming", "review"]);
    expect(names("wr")[0]).toBe("superpowers:writing-plans");
  });

  it("名前の先頭一致が先頭に出る", () => {
    expect(names("com")[0]).toBe("compact");
  });

  it("名前の先頭・: の後ろ・名前の途中・説明の順に並べ、同じ段の中は元の順にする", () => {
    const command = (name: string, description = "") => ({ name, description, argumentHint: "" });
    // 期待する順と逆の段の順に並べる
    const commands = [
      command("history", "log を見る"),
      command("changelog"),
      command("auth:login"),
      command("logout"),
      command("login"),
    ];
    expect(matchCommands(commands, "log").map((c) => c.name)).toEqual([
      "logout",
      "login",
      "auth:login",
      "changelog",
      "history",
    ]);
  });

  it("当たらないものは外し、空なら全部を元の順で返す", () => {
    expect(names("zzz")).toEqual([]);
    expect(names("")).toEqual(sampleCommands.map((c) => c.name));
  });
});

describe("firstLine", () => {
  it("説明の 1 行目を返す", () => {
    expect(firstLine("a\nb")).toBe("a");
  });
});
