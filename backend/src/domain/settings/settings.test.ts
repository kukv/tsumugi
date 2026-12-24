import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import * as settings from "./settings";

describe("TestNewLocations", () => {
  test("NewLocations", () => {
    const abs = fspathtest.abs;

    // 置き場所が 0 個
    expect(() => settings.newLocations([], abs("/w"))).toThrow(ValidationError);
    expect(() => settings.newLocations([], abs("/w"))).toThrow(
      "入力が正しくありません: リポジトリの置き場所を 1 つ以上指定してください",
    );
    // ワークスペースの置き場所が無い
    expect(() => settings.newLocations([abs("/a")], fspath.zeroAbs)).toThrow(ValidationError);

    const got = settings.newLocations([abs("/a"), abs("/A"), abs("/b")], abs("/w"));
    // 値オブジェクトは private フィールドを持つので toEqual では比べられない。文字列の形で比べる
    expect(got.repoRoots.map(String)).toEqual([abs("/a"), abs("/b")].map(String));

    // 置き場所が無いのに Ready でない
    expect(new settings.Settings({ locations: settings.zeroLocations }).ready()).toBe(false);
    // 置き場所があるのに Ready
    expect(new settings.Settings({ locations: got }).ready()).toBe(true);
  });
});
