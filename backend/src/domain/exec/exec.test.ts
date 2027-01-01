import { describe, expect, test } from "bun:test";
import { ValidationError } from "../errors";
import { isExcluded, isRefused, newCommand } from "./exec";

describe("newCommand", () => {
  const good: [raw: string, args: string[]][] = [
    ["  docker \t ps  ", ["docker", "ps"]],
    [`docker run -e 'A=$X;*' "a b"c ''`, ["docker", "run", "-e", "A=$X;*", "a bc", ""]],
    ["docker ps --format {{.Names}}", ["docker", "ps", "--format", "{{.Names}}"]],
    ["docker run a#b x~y", ["docker", "run", "a#b", "x~y"]],
    ["git clone https://example.com/a.git vendor/a", ["git", "clone", "https://example.com/a.git", "vendor/a"]],
  ];
  for (const [raw, args] of good) test(raw, () => expect(newCommand(raw).args).toEqual(args));

  test("引用符の外の空白だけを 1 つにそろえる", () => {
    expect(newCommand(" docker   run  'a  b' ").toString()).toBe("docker run 'a  b'");
  });

  const simple = (what: string) =>
    `入力が正しくありません: ws_exec で実行できるのは、単純なコマンド 1 つだけです。${what} は使えません。文字として渡すなら '…' で囲んでください`;
  const first = (name: string) =>
    `入力が正しくありません: ${name} から始まるコマンドは実行できません。実行したいコマンドを直接渡してください`;
  const inside = (sub: string) =>
    `入力が正しくありません: git ${sub} には、作業場所の中を指す相対パスだけを渡してください`;
  const bad: [raw: string, message: string][] = [
    ["docker ps && ls", simple("&")],
    ["docker ps | cat", simple("|")],
    ["docker ps; ls", simple(";")],
    ["docker ps > out", simple(">")],
    ["docker ps 2>&1", simple(">")],
    ["docker run < in", simple("<")],
    ["(docker ps)", simple("(")],
    ["docker ps\nls", simple("改行")],
    ["docker ps #x", simple("#")],
    ["docker run $X", simple("$")],
    [`docker run "$(pwd)"`, simple("$")],
    ["docker run `pwd`", simple("`")],
    ['docker run "`pwd`"', simple("`")],
    ["docker run a\\ b", simple("\\")],
    ["docker rm a*", simple("*")],
    ["docker rm a?", simple("?")],
    ["docker rm [a]", simple("[")],
    ["docker run -v ~/x:/x", simple("~")],
    ["docker rm {a,b}", simple("{a,b}")],
    ["docker rm a{1..3}", simple("{a,b}")],
    ["docker \0", simple("NUL 文字")],
    ["docker 'a", "入力が正しくありません: コマンドの引用符が閉じていません"],
    ["  ", "入力が正しくありません: 実行するコマンドが空です"],
    ["'' a", "入力が正しくありません: 実行するコマンドが空です"],
    ["/usr/bin/docker ps", first("パス")],
    ["./docker ps", first("パス")],
    ["A=1 docker ps", first("変数の代入")],
    ["sudo docker ps", first("sudo")],
    ["s'udo' docker ps", first("sudo")],
    ["SUDO docker ps", first("SUDO")],
    ["sh -c 'docker ps'", first("sh")],
    ["cd web", first("cd")],
    ["git clone https://example.com/a.git /tmp/a", inside("clone")],
    ["git clone https://example.com/a.git '~/a'", inside("clone")],
    ["git -C ../x init", inside("init")],
    ["git init --separate-git-dir=/tmp/a", inside("init")],
    ["git bundle create a/../../b HEAD", inside("bundle")],
  ];
  for (const [raw, message] of bad) {
    test(JSON.stringify(raw), () => {
      let err: unknown;
      try {
        newCommand(raw);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toBe(message);
    });
  }
});

describe("照合", () => {
  const rows: [rule: string, command: string, want: boolean][] = [
    ["docker", "docker", true],
    ["docker", "docker ps", false],
    ["docker *", "docker", true],
    ["docker *", "docker ps -a", true],
    ["docker *", "dockerx", false],
    ["docker *", "DOCKER ps", false],
    ["docker:*", "docker ps", true],
    ["docker:*", "dockerx", false],
    ["docker*", "dockerx", true],
    ["docker compose *", "docker ps", false],
    ["docker compose *", "docker composes up", false],
    ["docker * ps", "docker -H x ps", true],
    ["docker * ps", "docker ps", false],
    ["docker.a *", "dockerxa b", false],
    ["docker run \\*", "docker run '*'", false],
    ["*", "kubectl get pods", true],
    ["docker run 'a\nb' *", "docker run 'a\nb' c", true],
    ["", "docker", false],
  ];
  test.each(rows)("%j は %j に一致するか: %p", (rule, command, want) => {
    expect(isExcluded({ excluded: [rule], refused: [] }, newCommand(command))).toBe(want);
  });

  test("拒否は、引用符や大文字で字面を変えても当てる", () => {
    const p = { excluded: [], refused: ["kubectl delete *", "docker push"] };
    for (const c of ["kubectl delete pod a", `kubectl "delete" pod`, "kube'ctl' delete", "KUBECTL delete x"]) {
      expect(isRefused(p, newCommand(c))).toBe(true);
    }
    for (const c of ["kubectl get pods", "docker push a"]) expect(isRefused(p, newCommand(c))).toBe(false);
  });
});
