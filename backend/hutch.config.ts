// @hutch cli=0.31.0 cottontail=0.7.3
export default {
	packageManager: "npm",
	scripts: {
		install: ["hutch", "install"],
		dev: ["hutch", "electrobun", "dev"],
		build: ["hutch", "electrobun", "build", "--env=stable"],
		typecheck: ["hutch", "pm", "exec", "--", "tsc", "--noEmit", "-p", "."],
	},
	electrobun: {
		version: "2.0.8",
	},
};
