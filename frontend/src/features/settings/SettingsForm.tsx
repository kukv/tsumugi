import { type ReactNode, useId, useLayoutEffect } from "react";
import { errorMessage } from "../../api/client";
import { Button } from "../../ui/Button";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { useKeepFocus } from "./useKeepFocus";
import type { useSettings } from "./useSettings";

type Props = {
  title: string;
  settings: ReturnType<typeof useSettings>;
  dirty: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSave: () => void;
  pending: boolean;
  disabled?: boolean;
  error: Error | null;
  children: ReactNode;
};

export function SettingsForm({
  title,
  settings,
  dirty,
  onDirtyChange,
  onSave,
  pending,
  disabled,
  error,
  children,
}: Props) {
  const heading = useId();
  useLayoutEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useKeepFocus();
  const canSave = dirty && !pending && !disabled;
  return (
    <section aria-labelledby={heading}>
      <h2 id={heading} className="mt-0 mb-5 text-lg font-semibold">
        {title}
      </h2>
      {settings.data ? (
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) onSave();
          }}
        >
          {children}
          {error && <ErrorText>{errorMessage(error)}</ErrorText>}
          <div className="flex justify-end border-t border-line pt-4">
            <Button
              variant="primary"
              type="submit"
              disabled={!canSave}
              loading={pending}
              // macOS の WebKit は押してもフォーカスを当てない。保存の前の確かめから戻れるように当てておく
              onClick={(e) => e.currentTarget.focus()}
            >
              保存
            </Button>
          </div>
        </form>
      ) : settings.isError ? (
        <ErrorState
          message={errorMessage(settings.error)}
          onRetry={() => void settings.refetch()}
          retrying={settings.isFetching}
        />
      ) : (
        <div className="flex justify-center p-6 text-ink-sub">
          <Spinner />
        </div>
      )}
    </section>
  );
}
