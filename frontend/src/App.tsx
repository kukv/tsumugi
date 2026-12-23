import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "./api/client";
import { useApp } from "./app/AppProviders";
import { NoticeHost } from "./app/NoticeHost";
import { Shell } from "./app/Shell";
import { SetupScreen } from "./features/settings/SetupScreen";
import { ErrorState } from "./ui/ErrorState";
import { Spinner } from "./ui/Spinner";

// 置き場所が決まるまでは初回の設定画面だけを出し、ワークスペースもタスクも作らせない
function Root() {
  const { api } = useApp();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.settings() });
  if (!settings.data) {
    return (
      <div className="flex h-full items-center justify-center bg-glass text-ink-sub">
        {settings.isError ? (
          <ErrorState
            message={errorMessage(settings.error)}
            onRetry={() => void settings.refetch()}
            retrying={settings.isFetching}
          />
        ) : (
          <Spinner />
        )}
      </div>
    );
  }
  return settings.data.ready ? <Shell /> : <SetupScreen initial={settings.data} />;
}

function App() {
  return (
    <>
      <Root />
      <NoticeHost />
    </>
  );
}

export default App;
