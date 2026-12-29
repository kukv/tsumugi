// errorKind はログに残すエラーの種類。通信や Tailscale の文には、相手の PC の名前や利用者名が入りうるので、文は残さない。
export function errorKind(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}
