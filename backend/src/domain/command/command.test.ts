import { describe, expect, test } from "bun:test";
import * as command from "./command";

function named(...names: string[]): command.Command[] {
  return names.map((name) => new command.Command({ name, description: "", argumentHint: "" }));
}

describe("TestUsableDropsScreenOnly", () => {
  test("UsableDropsScreenOnly", () => {
    const got = command.usable(
      named("doctor", "compact", "color", "focus", "superpowers:brainstorming", "reload-plugins", "plugin:doctor"),
    );
    expect(got).toEqual(named("compact", "superpowers:brainstorming", "plugin:doctor"));
    // 0 件でも空の配列
    expect(command.usable(named("doctor"))).toEqual([]);
  });
});

describe("TestPrefer", () => {
  test("Prefer", () => {
    const own = named("compact");
    const fallback = named("clear", "review");
    // own があれば own
    expect(command.prefer(own, fallback)).toEqual(own);
    // own が空なら fallback
    expect(command.prefer([], fallback)).toEqual(fallback);
    // 両方空なら空の配列
    expect(command.prefer([], [])).toEqual([]);
  });
});
