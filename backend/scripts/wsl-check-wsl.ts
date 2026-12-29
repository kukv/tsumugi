// wsl-check を CI で確かめるための、偽の wsl.exe。--list には 1 つだけ答え、--exec のコマンドを、WSL でなくこの OS で動かす。
// Windows では /bin/sh を Git に付いた sh.exe に読み替える。引数がそのまま渡ることは、これで確かめられる。
// 本物の wsl.exe が引数をどう渡すか、Linux の実行ファイルが動くかは、実機でしか分からない。
const args = process.argv.slice(2);
if (args[0] === "--list") {
  console.log("  NAME      STATE           VERSION\n* fake      Running         2");
  process.exit(0);
}
const [cmd = "", ...rest] = args.slice(args.indexOf("--exec") + 1);
const sh = process.platform === "win32" && cmd === "/bin/sh" ? String.raw`C:\Program Files\Git\usr\bin\sh.exe` : cmd;
const p = Bun.spawn([sh, ...rest], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
process.exit(await p.exited);
