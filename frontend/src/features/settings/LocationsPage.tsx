import { useState } from "react";
import { type Locations, LocationsFields, useLocationsReady } from "./LocationsFields";
import { SettingsForm } from "./SettingsForm";
import { useSaveLocations, useSettings } from "./useSettings";

export function LocationsPage({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const settings = useSettings();
  const save = useSaveLocations({ refreshOnError: true });
  const [edited, setEdited] = useState<Locations | null>(null);
  const locations = edited ?? {
    repoRoots: settings.data?.repoRoots ?? [],
    workspaceRoot: settings.data?.workspaceRoot ?? "",
  };
  const ready = useLocationsReady(locations);

  return (
    <SettingsForm
      title="置き場所"
      settings={settings}
      dirty={edited !== null}
      onDirtyChange={onDirtyChange}
      onSave={() => save.mutate(locations, { onSuccess: () => setEdited(null) })}
      pending={save.isPending}
      disabled={!ready}
      error={save.error}
    >
      <LocationsFields
        value={locations}
        onChange={(next) => {
          setEdited(next);
          if (save.isError) save.reset();
        }}
        createNote="保存時に作成します"
        disabled={save.isPending}
      />
    </SettingsForm>
  );
}
