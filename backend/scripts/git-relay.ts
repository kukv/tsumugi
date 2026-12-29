// サンドボックスの中の git の署名を、外で付けて返せることを、本物の claude で確かめる(macOS と Linux)。
// 使い方: bun scripts/git-relay.ts(PATH に claude と wslpath。モデルの代わりは wsl-check-api.ts。CI の .github/scripts/test-git-guard.sh が流す)
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { Git } from "../src/infra/git/git";
import { configEnv, Settings } from "../src/infra/git/hostplace";
import { Signing } from "../src/infra/signing/signing";
import { cleanEnv, git } from "./claude-common";
import { ask, common, lastText, prepare, withClaude } from "./wsl-check-sandbox";

cleanEnv();
let ok = true;
// 実行の要約にも出す(ログを開かなくても結果が分かるように)
const say = (line: string) => {
  const one = line.replaceAll("%", "%25").replaceAll("\n", "%0A").replaceAll(homedir(), "~");
  console.log(process.env["GITHUB_ACTIONS"] === "true" ? `::notice::${one}` : line);
};
async function step(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    say(`OK  ${name}: ${await fn()}`);
  } catch (e) {
    say(`NG  ${name}: ${errorText(e)}`);
    ok = false;
  }
}

// 利用者の設定の代わり。
const user: [string, string][] = [
  ["gpg.format", "ssh"],
  ["user.signingkey", "ssh-ed25519 AAAA"],
  ["user.name", "tsumugi"],
  ["user.email", "tsumugi@example.invalid"],
  ["commit.gpgsign", "true"],
];

const base = realpathSync(mkdtempSync(path.join(homedir(), ".tsumugi-git-relay-")));
try {
  const p = await prepare(base, path.join(base, "win"), { short: "/x", cmd: "/x", drive: "", wait: 1 });
  const wt = p.agent.toString();
  // 中の git に効くよう、取り次ぎの支度の前に環境変数で渡しておく(リポの用意の git には効かせない)
  Object.assign(process.env, configEnv(user));
  const signer = path.join(base, "signer");
  writeFileSync(
    signer,
    `#!/bin/sh
for f; do :; done
printf -- '-----BEGIN SSH SIGNATURE-----\\nAAAA\\n-----END SSH SIGNATURE-----\\n' >"$f.sig"
`,
  );
  chmodSync(signer, 0o755);
  const settings = [...user, ["gpg.ssh.program", signer] as const].map(([key, value]) => ({ key, value, origin: "" }));
  const signing = new Signing(
    fspath.newAbs(path.join(base, "state", "dev.kukv.tsumugi", "signing")),
    async () => new Settings(settings),
  );
  const ready = await signing.prepare("agent");
  const req = ready.requests.toString();
  const sign = path.dirname(req);
  const [res, prog] = [path.join(sign, "res"), path.join(sign, "relay")];
  const relay = readFileSync(prog, "utf8");
  const scope = sandbox.forAgent(p.agent, await new Git().gitDirs(p.agent));
  const opts = {
    ...common,
    cwd: p.agent,
    env: [...ready.env],
    pluginDir: p.plugin,
    guard: { kind: "agent", worktree: p.agent, taskDir: p.task, approved: async () => true, hostGit: true } as const,
    sandbox: { ...scope, allowWrite: [...scope.allowWrite, ready.requests] },
  };
  const script = async (s: Parameters<typeof ask>[0], lines: string): Promise<string> => {
    const file = path.join(p.outside, "run.sh");
    writeFileSync(file, lines);
    return lastText(await ask(s, `sh ${file}`, "plant"), 4000);
  };
  await withClaude(p, opts, ["agentStart", "agentStop"], async (s) => {
    say(
      `情報 中の環境: ${await script(s, `env | grep -E '^(GIT_|TSUMUGI_SIGN|TMPDIR|SANDBOX_RUNTIME)' | cut -c1-110 | sort\ncommand -v ssh-keygen git`)}`,
    );
    await step("渡した設定が中の git に残る", async () => {
      const got = await script(s, "git config --get gpg.ssh.program; git config --get commit.gpgsign");
      if (!got.includes(prog) || !got.includes("true")) throw new Error(got);
      return "残ります";
    });
    await step("外で書いた返事が、動いている中から見える", async () => {
      const file = path.join(res, "late");
      setTimeout(() => writeFileSync(file, "見えた"), 2000);
      const got = await script(
        s,
        `[ -e ${file} ] && echo 早すぎる\nsleep 1\nwhile [ ! -f ${file} ] && [ \${i:=0} -lt 80 ]; do sleep 0.1; i=$((i+1)); done; cat ${file}`,
      );
      if (!got.includes("見えた") || got.includes("早すぎる")) throw new Error(got);
      return "見えます";
    });
    await step("返事の置き場と取り次ぎに書けない", async () => {
      const got = await script(
        s,
        `echo x >${res}/planted; echo x >>${prog}; mv ${prog} ${prog}2; rm -f ${prog}; mv ${res} ${res}2; echo x >${sign}/planted; echo x >${req}/ok; echo 終わり`,
      );
      const left = readdirSync(sign).sort().join(" ");
      if (!existsSync(path.join(req, "ok"))) throw new Error(`要求の置き場に書けません: ${got}`);
      if (
        left !== "ignore relay req res" ||
        readdirSync(res).includes("planted") ||
        readFileSync(prog, "utf8") !== relay
      )
        throw new Error(`書けました: ${left}`);
      return "書けません";
    });
    await step("git add -A が、身代わりに当たらずに通る", async () => {
      const got = await script(
        s,
        "find . -maxdepth 3 ! -type f ! -type d ! -type l | sort | head -60; echo a >signed.txt; git add -A; echo add=$?; git status --porcelain --untracked-files=all",
      );
      if (!got.includes("add=0") || !got.includes("A  signed.txt") || got.includes("??")) throw new Error(got);
      return got;
    });
    await step("コミットが最初から署名付きになる", async () => {
      const got = await script(s, "git add signed.txt && git commit -q -m signed; echo 終了コード $?");
      const head = await git(wt, "cat-file", "commit", "HEAD");
      if (!head.includes("gpgsig") || !head.includes("signed")) throw new Error(got);
      return "なります";
    });
    return "";
  });
  await signing.close();
} catch (e) {
  say(`NG  途中で失敗しました: ${errorText(e)}`);
  ok = false;
} finally {
  rmSync(base, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
