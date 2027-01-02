// 変わったファイルを、判定に使う区分に分ける。パスは git の書き方(区切りは /、リポの先頭から)。

// tsumugi の単体のテスト
export function isUnitTest(path: string): boolean {
  return /^(?:backend|frontend)\/.*\.test\.tsx?$/.test(path);
}

export function isScenario(path: string): boolean {
  return /^e2e\/scenarios\/.*\.spec\.ts$/.test(path);
}

// テストと、テストだけが使うもの(偽物、補助、録画)。修正前のコードに戻すとき、PR のものを残す
export function isTestSide(path: string): boolean {
  return (
    isUnitTest(path) ||
    path.startsWith("e2e/") ||
    path.startsWith("frontend/src/testing/") ||
    path.startsWith("docs/fixtures/") ||
    /(?:^|\/)testdata\//.test(path) ||
    /^backend\/src\/(?:.*\/)?[a-z]+test\//.test(path)
  );
}

// 人に聞く変更が起きうる場所(設計書の「人に聞く変更」の 2、3、5)
export const areaNames = ["保存データ", "守り", "判定の仕組み"] as const;

export type Area = (typeof areaNames)[number];

const areas: Readonly<Record<Area, readonly RegExp[]>> = {
  保存データ: [/^backend\/src\/infra\/filestore\//],
  守り: [
    /^backend\/src\/domain\/(?:guard|sandbox|exec)\//,
    /^backend\/src\/infra\/agent\/(?:guard|sandbox)\.ts$/,
    /^backend\/src\/infra\/agent\/claude\/(?:adapter|hook|sandbox|options)\.ts$/,
    /^backend\/src\/infra\/agent\/codex\/(?:adapter|launch|protocol|guard|profile|rules|shell|exec|patch)\.ts$/,
    /^backend\/src\/infra\/(?:configroot|claudesettings)\//,
    // 起動のときに渡すガードとサンドボックスの範囲
    /^backend\/src\/main\/spec\.ts$/,
    // サンドボックスの外で動かす道具の、許可と拒否
    /^backend\/src\/app\/(?:launch|exec)\/service\.ts$/,
    // 別の PC との通信の、相手の確かめと上限
    /^backend\/src\/infra\/remotelink\/(?:link|certificate)\.ts$/,
    // 鍵の置き場所
    /^backend\/src\/infra\/config\/config\.ts$/,
  ],
  判定の仕組み: [
    /^\.github\//,
    /^\.claude\/rules\/testing\.md$/,
    /^backend\/scripts\/evidence\//,
    /^backend\/scripts\/[^/]*-guard-smoke\.ts$/,
    /^e2e\/(?!scenarios\/)/,
  ],
};

// 保存データを読み書きできる約束。テストの側にあるが、変えたら人に聞く
const compat = /^backend\/src\/infra\/filestore\/(?:compat\.test\.ts$|testdata\/compat\/)/;

export function areaOf(path: string): Area | undefined {
  // ほかのテストは、消えたテストの検査が見る
  if (isTestSide(path) && !path.startsWith("e2e/") && !compat.test(path)) {
    return undefined;
  }
  for (const area of ["保存データ", "守り", "判定の仕組み"] as const) {
    if (areas[area].some((pattern) => pattern.test(path))) {
      return area;
    }
  }
  return undefined;
}
