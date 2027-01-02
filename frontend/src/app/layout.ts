// 画面の列の幅(px)。会話は conversation を下回らせない
// 左端の列は、macOS の信号ボタン(左端 20〜80)が収まる幅
export const rail = 84;
const list = 300;
const conversation = 480;
const panel = 290;
// 列の間と右端の余白
export const gap = 6;

type Columns = { list: boolean; panel: boolean };

// 窓の幅に入る列を返す。入らなければ、右のパネル、一覧の順にたたむ。望んでいない列は開かない
export function fitLayout(width: number, want: Columns): Columns {
  const listFits = width >= rail + list + conversation + 3 * gap;
  const withList = want.list ? list + gap : 0;
  const panelFits = width >= rail + withList + conversation + panel + 3 * gap;
  return {
    list: want.list && listFits,
    panel: want.panel && panelFits && (!want.list || listFits),
  };
}
