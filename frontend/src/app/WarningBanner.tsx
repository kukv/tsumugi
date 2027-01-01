import { useQuery } from "@tanstack/react-query";
import { Banner } from "../ui/Banner";
import { useApp } from "./AppProviders";
import { queryKeys } from "./queryKeys";

// 5 秒おきに、35 秒後まで取り直す
const refetchMs = 5000;
const maxFetches = 8;

// 起動時にバックエンドが集めた警告(Claude Code の版の違いなど)を上部の帯に出す。無ければ何も出さない
export function WarningBanner() {
  const { api } = useApp();
  // 起動時に決まる。Codex が使えない理由だけは、確かめ(上限 30 秒)が終わってから足されるので、そのあいだは取り直す
  const warnings = useQuery({
    queryKey: queryKeys.warnings,
    queryFn: () => api.warnings(),
    staleTime: Infinity,
    refetchInterval: ({ state }) => (state.dataUpdateCount < maxFetches ? refetchMs : false),
  });
  if (!warnings.data || warnings.data.length === 0) return null;
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-line px-5 py-2.5">
      {warnings.data.map((w) => (
        <Banner key={w} tone="warning">
          {w}
        </Banner>
      ))}
    </div>
  );
}
