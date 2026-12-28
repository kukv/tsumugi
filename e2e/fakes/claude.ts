// 偽の claude コマンド。bun build --compile で実行ファイルにする。Agent SDK と標準入出力で話し、受け取った文をそのまま返す。
// 文に「許可」があれば、先に許可を求め、答えを待ってから結果を返す。
// 「合図」があれば、ホームに signal というファイルができるまで返事を待つ。
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { testedVersion } from "../../backend/src/infra/agent/claude/version";

type Line =
  | { type: "control_request"; request_id: string; request: { subtype: string } }
  | { type: "control_response"; response: { response?: { behavior?: string } } }
  | { type: "user"; message: { content: string | { type: string; text?: string }[] } };

if (process.argv.includes("--version")) {
  console.log(`${testedVersion} (Claude Code)`);
  process.exit(0);
}

// 続きから起動されたら、本物と同じく同じセッションを名乗る
const resume = "--resume=";
const session_id = process.argv.find((arg) => arg.startsWith(resume))?.slice(resume.length) ?? crypto.randomUUID();

function write(line: object): void {
  process.stdout.write(`${JSON.stringify({ session_id, uuid: crypto.randomUUID(), ...line })}\n`);
}

function reply(text: string): void {
  write({
    type: "assistant",
    parent_tool_use_id: null,
    message: { id: crypto.randomUUID(), type: "message", role: "assistant", content: [{ type: "text", text }] },
  });
  endTurn();
}

function endTurn(): void {
  write({ type: "result", subtype: "success", is_error: false, result: "" });
}

function onLine(line: Line): void {
  switch (line.type) {
    case "control_request": {
      // settings_applied が無いと、SDK は設定(ガードとサンドボックス)が届いていないとみなして止める
      const response =
        line.request.subtype === "initialize"
          ? { commands: [], models: [], hook_on_failure_supported: true, settings_applied: true }
          : {};
      write({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response } });
      if (line.request.subtype === "interrupt") endTurn();
      return;
    }
    case "control_response":
      reply(line.response.response?.behavior === "allow" ? "許可されました" : "拒否されました");
      return;
    case "user": {
      const { content } = line.message;
      const text = typeof content === "string" ? content : content.map((c) => c.text ?? "").join("");
      write({ type: "system", subtype: "init" });
      if (text.includes("許可")) {
        const request = {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "echo こんにちは" },
          tool_use_id: crypto.randomUUID(),
        };
        write({ type: "control_request", request_id: crypto.randomUUID(), request });
      } else if (text.includes("合図")) {
        const timer = setInterval(() => {
          if (!existsSync(path.join(homedir(), "signal"))) return;
          clearInterval(timer);
          reply(`受け取りました: ${text}`);
        }, 50);
      } else {
        reply(`受け取りました: ${text}`);
      }
      return;
    }
    default:
      line satisfies never;
  }
}

let rest = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  const lines = (rest + chunk).split("\n");
  rest = lines.pop() ?? "";
  for (const line of lines) if (line !== "") onLine(JSON.parse(line) as Line);
});
process.stdin.on("end", () => process.exit(0));
