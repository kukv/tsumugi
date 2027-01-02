import { ConflictError, NotFoundError, quote, ValidationError } from "../errors";
import { newUUIDv7, parseUUID } from "../id";
import { equalFold, trimSpace } from "../strings";
import type { Workspace } from "./workspace";

let createID: (value: string) => GroupID;
let createTitle: (value: string) => GroupTitle;

export class GroupID {
  private constructor(private readonly value: string) {}

  static {
    createID = (value) => new GroupID(value);
  }

  toString(): string {
    return this.value;
  }

  equals(other: GroupID): boolean {
    return this.value === other.value;
  }
}

export function newGroupID(): GroupID {
  return createID(newUUIDv7());
}

export function parseGroupID(raw: string): GroupID {
  try {
    return createID(parseUUID(raw));
  } catch (cause) {
    throw new ValidationError(`グループの ID ${quote(raw)} が正しくありません`, { cause });
  }
}

export class GroupTitle {
  private constructor(private readonly value: string) {}

  static {
    createTitle = (value) => new GroupTitle(value);
  }

  toString(): string {
    return this.value;
  }
}

const titleMaxLen = 100;
const control = /[\x00-\x1f\x7f-\x9f]/u;

export function newGroupTitle(raw: string): GroupTitle {
  const title = trimSpace(raw);
  if (title === "") throw new ValidationError("グループの名前を入力してください");
  if (control.test(title)) throw new ValidationError("グループの名前に制御文字は使えません");
  if ([...title].length > titleMaxLen) {
    throw new ValidationError(`グループの名前は ${titleMaxLen} 文字までです`);
  }
  return createTitle(title);
}

export type Group = { readonly id: GroupID; readonly title: GroupTitle };

export function requireGroup(w: Workspace, id: GroupID): Group {
  const group = w.groups.find((group) => group.id.equals(id));
  if (group === undefined) throw new NotFoundError(`グループ ${id.toString()}`);
  return group;
}

function requireUniqueTitle(groups: readonly Group[], title: GroupTitle): void {
  const raw = title.toString();
  if (groups.some((group) => equalFold(group.title.toString(), raw))) {
    throw new ConflictError(`同じ名前のグループがあります: ${raw}`);
  }
}

export function addGroup(w: Workspace, g: Group): Workspace {
  requireUniqueTitle(w.groups, g.title);
  return { ...w, groups: [...w.groups, g] };
}

export function renameGroup(w: Workspace, id: GroupID, title: GroupTitle): Workspace {
  const group = requireGroup(w, id);
  requireUniqueTitle(
    w.groups.filter((other) => other !== group),
    title,
  );
  return { ...w, groups: w.groups.map((other) => (other === group ? { ...group, title } : other)) };
}

export function removeGroup(w: Workspace, id: GroupID): Workspace {
  const group = requireGroup(w, id);
  return { ...w, groups: w.groups.filter((other) => other !== group) };
}
