import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { limits, longestSeconds, redact, waitSeconds } from "./wsl-check-sandbox";

test("台本の待ちは、外と中の上限と、Bash の道具の上限(170 秒)に収まる", () => {
  expect(waitSeconds + 20).toBeLessThanOrEqual(limits.outside);
  expect(limits.outside).toBeLessThan(limits.bash);
  expect(limits.bash).toBeLessThan(170);
  expect(longestSeconds).toBeLessThan(20 * 60);
});

test("送ってもらう出力から、名前の入ったパスとメールアドレスと鍵を隠す", () => {
  const text = `${homedir()}/x /home/taro/a /mnt/c/Users/Taro/b C:\\Users\\Taro\\c a.b@example.com sk-ant-0123456789 終わり`;
  expect(redact(text)).toBe("~/x /home/<名前>/a /mnt/c/Users/<名前>/b C:\\Users\\<名前>\\c <メール> <鍵> 終わり");
});
