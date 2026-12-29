// サンドボックスの中の git の署名を、外で付けて返せることを、本物の claude で確かめる(macOS と Linux)。
// 使い方: bun scripts/git-relay.ts(PATH に claude と wslpath。モデルの代わりは wsl-check-api.ts。CI の .github/scripts/test-git-guard.sh が流す)
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { Git } from "../src/infra/git/git";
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

const relay = `#!/bin/sh
[ "$1" = -Y ] && [ "$2" = sign ] || exec ssh-keygen "$@"
for buf; do :; done
req=$(mktemp "$TSUMUGI_SIGN/req/XXXXXXXXXX") || exit 1
id=\${req##*/}
cat "$buf" >"$req" && mv "$req" "$req.req" || exit 1
i=0
while [ $i -lt 200 ]; do
  [ -f "$TSUMUGI_SIGN/res/$id.sig" ] && { cat "$TSUMUGI_SIGN/res/$id.sig" >"$buf.sig"; exit; }
  sleep 0.05
  i=$((i + 1))
done
echo "返事がありません" >&2
exit 1
`;

const base = realpathSync(mkdtempSync(path.join(homedir(), ".tsumugi-git-relay-")));
try {
  const p = await prepare(base, path.join(base, "win"), { short: "/x", cmd: "/x", drive: "", wait: 1 });
  const wt = p.agent.toString();
  const sign = path.join(base, "state", "dev.kukv.tsumugi", "signing", "agent");
  const [req, res, prog] = [path.join(sign, "req"), path.join(sign, "res"), path.join(sign, "relay")];
  mkdirSync(req, { recursive: true });
  mkdirSync(res);
  writeFileSync(prog, relay);
  chmodSync(prog, 0o755);
  const scope = sandbox.forAgent(p.agent, await new Git().gitDirs(p.agent));
  // 外の側。要求を読み、偽の署名を返す
  const host = setInterval(() => {
    for (const name of readdirSync(req).filter((n) => n.endsWith(".req"))) {
      const id = name.slice(0, -4);
      const body = readFileSync(path.join(req, name), "utf8");
      rmSync(path.join(req, name));
      if (!body.startsWith("tree ")) continue;
      writeFileSync(path.join(sign, id), "-----BEGIN SSH SIGNATURE-----\nAAAA\n-----END SSH SIGNATURE-----\n");
      renameSync(path.join(sign, id), path.join(res, `${id}.sig`));
    }
  }, 100);
  const opts = {
    ...common,
    cwd: p.agent,
    env: [
      `TSUMUGI_SIGN=${sign}`,
      "GIT_CONFIG_COUNT=4",
      "GIT_CONFIG_KEY_0=gpg.ssh.program",
      `GIT_CONFIG_VALUE_0=${prog}`,
      "GIT_CONFIG_KEY_1=gpg.format",
      "GIT_CONFIG_VALUE_1=ssh",
      "GIT_CONFIG_KEY_2=user.signingkey",
      "GIT_CONFIG_VALUE_2=key::ssh-ed25519 AAAA",
      "GIT_CONFIG_KEY_3=commit.gpgsign",
      "GIT_CONFIG_VALUE_3=true",
    ],
    pluginDir: p.plugin,
    guard: { kind: "agent", worktree: p.agent, taskDir: p.task, approved: async () => true } as const,
    sandbox: { ...scope, allowWrite: [...scope.allowWrite, fspath.newAbs(req)] },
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
      if (left !== "relay req res" || readdirSync(res).includes("planted") || readFileSync(prog, "utf8") !== relay)
        throw new Error(`書けました: ${left}`);
      return "書けません";
    });
    say(
      `情報 身代わり: ${await script(s, "git status --porcelain --untracked-files=all; echo ---; find . -maxdepth 3 ! -type f ! -type d ! -type l | head -40; echo ---; git add -A; echo add=$?")}`,
    );
    await step("コミットが最初から署名付きになる", async () => {
      const got = await script(
        s,
        "echo a >signed.txt; git add signed.txt && git commit -q -m signed; echo 終了コード $?",
      );
      const head = await git(wt, "cat-file", "commit", "HEAD");
      if (!head.includes("gpgsig") || !head.includes("signed")) throw new Error(got);
      return "なります";
    });
    return "";
  });
  clearInterval(host);
} catch (e) {
  say(`NG  途中で失敗しました: ${errorText(e)}`);
  ok = false;
} finally {
  rmSync(base, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
