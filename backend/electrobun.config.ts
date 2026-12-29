import type { ElectrobunConfig } from "electrobun";
// 版は package.json に一つだけ置く。リリースの workflow はビルドの前にタグの版で書き換える
import pkg from "./package.json";

export default {
  app: {
    name: "tsumugi",
    identifier: "dev.kukv.tsumugi-check",
    version: pkg.version,
  },
  build: {
    mainProcess: "bun",
    bun: {
      entrypoint: "src/main/index.ts",
    },
    copy: {
      "../frontend/dist": "views/mainview",
    },
    mac: {
      bundleCEF: false,
      // 初回の起動で自分を展開する形にせず、そのまま動く .app を dmg に入れる
      bundleMode: "expanded",
      // 配る dmg は .github/scripts/pack-macos.sh が .app から作るので、ここでは作らない
      createDmg: false,
      // scripts/iconset.sh で assets/appicon.png から作る
      icons: "icon.iconset",
    },
    linux: {
      bundleCEF: false,
    },
    win: {
      bundleCEF: false,
      icon: "assets/icon.ico",
    },
  },
  release: {
    // 自動の更新はしない(更新は dmg と Scoop で配り直す)
    updateAuthority: "none",
    generatePatch: false,
  },
} satisfies ElectrobunConfig;
