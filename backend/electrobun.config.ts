import type { ElectrobunConfig } from "electrobun";

export default {
	app: {
		name: "tsumugi",
		identifier: "dev.kukv.tsumugi",
		version: "0.0.1",
	},
	build: {
		mainProcess: "bun",
		bun: {
			entrypoint: "src/main/index.ts",
		},
		copy: {
			"../frontend/dist-electrobun": "views/mainview",
		},
		mac: {
			bundleCEF: false,
		},
		linux: {
			bundleCEF: false,
		},
		win: {
			bundleCEF: false,
		},
	},
} satisfies ElectrobunConfig;
