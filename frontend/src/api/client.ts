import { Service } from "../../bindings/github.com/kukv/tsumugi/internal/desktop";
import type {
  BlockerView,
  CreateTaskInput,
  ItemView,
  SettingsView,
  TaskView,
  WorkspaceView,
} from "../../bindings/github.com/kukv/tsumugi/internal/desktop";

const internalMessage = "予期しないエラーが起きました";

// Go の MarshalError が返した { code, message, candidates? } を持つエラー
export class ApiError extends Error {
  readonly code: string;
  readonly candidates: string[];

  constructor(code: string, message: string, candidates: string[] = []) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.candidates = candidates;
  }
}

export interface Api {
  tree(): Promise<WorkspaceView[]>;
  warnings(): Promise<string[]>;
  ghqRepos(): Promise<string[]>;
  createWorkspace(name: string): Promise<void>;
  createTask(input: CreateTaskInput): Promise<TaskView>;
  timeline(agentId: string): Promise<ItemView[]>;
  send(agentId: string, text: string): Promise<void>;
  interrupt(agentId: string): Promise<void>;
  respondPermission(agentId: string, requestId: string, allow: boolean): Promise<void>;
  openInTerminal(agentId: string): Promise<void>;
  returnFromTerminal(agentId: string): Promise<void>;
  checkClose(taskId: string): Promise<BlockerView[]>;
  closeTask(taskId: string): Promise<void>;
  settings(): Promise<SettingsView>;
  saveSettings(input: SettingsView): Promise<void>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// 拒否の値の cause(MarshalError の JSON を読み込んだもの)だけから作る。
// 拒否の値そのものの message は Go のエラー文(内部のパスを含みうる)なので使わない
function toApiError(e: unknown): ApiError {
  const cause = isRecord(e) ? e.cause : undefined;
  if (!isRecord(cause) || typeof cause.code !== "string" || typeof cause.message !== "string") {
    return new ApiError("internal", internalMessage);
  }
  const candidates = Array.isArray(cause.candidates)
    ? cause.candidates.filter((c): c is string => typeof c === "string")
    : [];
  return new ApiError(cause.code, cause.message, candidates);
}

async function call<T>(run: () => PromiseLike<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw toApiError(e);
  }
}

// 生成された型は一覧を T[] | null にするので、null を [] にそろえる(Go は空でも [] を返す)
async function list<T>(run: () => PromiseLike<T[] | null>): Promise<T[]> {
  return (await call(run)) ?? [];
}

export function createApi(): Api {
  return {
    tree: () => list(() => Service.Tree()),
    warnings: () => list(() => Service.Warnings()),
    ghqRepos: () => list(() => Service.GhqRepos()),
    createWorkspace: (name) => call(() => Service.CreateWorkspace(name)),
    createTask: (input) => call(() => Service.CreateTask(input)),
    timeline: (agentId) => list(() => Service.Timeline(agentId)),
    send: (agentId, text) => call(() => Service.Send(agentId, text)),
    interrupt: (agentId) => call(() => Service.Interrupt(agentId)),
    respondPermission: (agentId, requestId, allow) =>
      call(() => Service.RespondPermission(agentId, requestId, allow)),
    openInTerminal: (agentId) => call(() => Service.OpenInTerminal(agentId)),
    returnFromTerminal: (agentId) => call(() => Service.ReturnFromTerminal(agentId)),
    checkClose: (taskId) => list(() => Service.CheckClose(taskId)),
    closeTask: (taskId) => call(() => Service.CloseTask(taskId)),
    settings: () => call(() => Service.Settings()),
    saveSettings: (input) => call(() => Service.SaveSettings(input)),
  };
}
