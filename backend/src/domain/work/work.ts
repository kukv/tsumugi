// エージェントに任せる作業の種類。自動で作るときのモデルとエフォートを、種類ごとに決めるために使う。
import { quote, ValidationError } from "../errors";

export type Kind = "research" | "design" | "implementation" | "review";

// 全部の種類。画面に並べる順。
export const kinds: readonly Kind[] = ["research", "design", "implementation", "review"];

export function parseKind(raw: string): Kind {
  const found = kinds.find((k) => k === raw);
  if (found === undefined) {
    throw new ValidationError(`作業の種類 ${quote(raw)} が正しくありません。選べるのは ${kinds.join("、")} です`);
  }
  return found;
}

// 利用者に見せる名前。
export function label(kind: Kind): string {
  switch (kind) {
    case "research":
      return "調査";
    case "design":
      return "設計";
    case "implementation":
      return "実装";
    case "review":
      return "レビュー";
    default:
      return kind satisfies never;
  }
}

// 種類ごとの値を、kinds の順に of で作る。
export function byKind<T>(of: (kind: Kind) => T): Readonly<Record<Kind, T>> {
  return {
    research: of("research"),
    design: of("design"),
    implementation: of("implementation"),
    review: of("review"),
  };
}
