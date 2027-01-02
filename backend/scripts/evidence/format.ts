// PR から来た文字を、ワークフローのコマンドや Markdown として読まれないように逃がして出す。

// Finding の中身は、PR のファイル名やテストの名前を含みうるので信用しない
export interface Finding {
  readonly message: string;
  readonly path?: string | undefined;
  readonly line?: number | undefined;
}

export function annotation(level: "error" | "notice", { message, path: file, line }: Finding): string {
  const data = (text: string): string => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const property = (text: string): string => data(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
  const at = file === undefined ? "" : ` file=${property(file)}${line === undefined ? "" : `,line=${line}`}`;
  return `::${level}${at}::${data(message)}`;
}

export function item({ message, path: file, line }: Finding): string {
  const text = file === undefined ? message : `${file}${line === undefined ? "" : `:${line}`} ${message}`;
  return `- ${text.replace(/\s+/g, " ").replace(/[\\`*_[\]<>&|@#~]/g, (c) => `&#${c.codePointAt(0)};`)}`;
}
