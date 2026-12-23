import { expect, test } from "vitest";
import { isModShortcut, keyLabel } from "./platform";

test.each([
  ["mac", "S", true, "⌘⇧S"],
  ["mac", "Enter", false, "⌘Enter"],
  ["mac", "1", false, "⌘1"],
  ["windows", "S", true, "Ctrl+Shift+S"],
  ["windows", "Enter", false, "Ctrl+Enter"],
  ["windows", "1", false, "Ctrl+1"],
] as const)("%s の %s(shift: %s)は %s と出す", (platform, key, shift, label) => {
  expect(keyLabel(platform, key, shift)).toBe(label);
});

test.each([
  ["mac", { metaKey: true }, true],
  ["mac", { ctrlKey: true }, false],
  ["mac", { metaKey: true, ctrlKey: true }, false],
  ["mac", { metaKey: true, altKey: true }, false],
  ["windows", { ctrlKey: true }, true],
  ["windows", { metaKey: true }, false],
  ["windows", { ctrlKey: true, metaKey: true }, false],
  // AltGr は Ctrl と Alt が同時に立つ
  ["windows", { ctrlKey: true, altKey: true }, false],
] as const)("%s で %o はショートカットか: %s", (platform, keys, expected) => {
  expect(isModShortcut({ metaKey: false, ctrlKey: false, altKey: false, ...keys }, platform)).toBe(expected);
});
