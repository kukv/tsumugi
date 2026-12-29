import { useQuery } from "@tanstack/react-query";
import { Banner } from "../ui/Banner";
import { useApp } from "./AppProviders";
import { queryKeys } from "./queryKeys";

// 起動時にバックエンドが集めた警告(Claude Code の版の違いなど)を上部の帯に出す。無ければ何も出さない
export function WarningBanner() {
  const { api } = useApp();
  // 起動時に決まり、動いている間は変わらない
  const warnings = useQuery({ queryKey: queryKeys.warnings, queryFn: () => api.warnings(), staleTime: Infinity });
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
