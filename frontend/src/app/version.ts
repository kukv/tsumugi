// 画面に出す版。リリースはビルドの前にタグの版が backend/package.json に書かれるので、タグの表記に戻す。
// リポに置いたままの版(連番が 000)はリリースに使わないので、手元のビルドとみなす
export function versionLabel(version: string): string {
  return version.endsWith(".000") ? "dev" : `v${version}`;
}
