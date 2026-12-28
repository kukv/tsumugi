import { type ReactNode, useId, useState } from "react";
import { errorMessage, type MachineView } from "../../api/client";
import { MachineScope, useApp } from "../../app/AppProviders";
import { isLocal, isOnline, machineName } from "../../app/machines";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { RadioGroup } from "../../ui/RadioGroup";
import { Spinner } from "../../ui/Spinner";
import { TextField } from "../../ui/TextField";
import { type Locations, LocationsFields, useLocationsReady } from "../settings/LocationsFields";
import { useSaveLocations, useSettings, useSuggestedRepoRoot } from "../settings/useSettings";
import { useCreateWorkspace } from "./useWorkspaceActions";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 触れる PC。つながっているものが 2 台以上なら、どこに作るかを選ばせる。先頭は手元の PC
  machines: MachineView[];
  // 作り終えた後(ツリーを取り直してから)
  onCreated: (machine: string, name: string) => void;
};

// ワークスペースを作る。名前の形はバックエンドが判定し、エラーは欄の下に出す
export function NewWorkspaceDialog(props: Props) {
  // 閉じている間は描かず、開くたびに入力を空にする
  return props.open ? <NewWorkspaceContent {...props} /> : null;
}

function NewWorkspaceContent({ machines, ...rest }: Props) {
  // 作る先。既定は触っている PC で、つながっていなければ手元
  const { machine: current, online } = useApp();
  const [target, setTarget] = useState(online ? current.id : machines[0].id);
  const [name, setName] = useState("");
  // 選んだあとに切れても、入力を残す。作ろうとすると、切れていることが欄の下に出る
  const machine = machines.find((m) => m.id === target) ?? machines[0];
  const choices = machines.filter((m) => isOnline(m) || m.id === machine.id);
  return (
    <MachineScope machine={machine}>
      {/* PC を替えたら、前の PC の置き場所の入力とエラーは捨てる。名前は残す */}
      <NewWorkspaceForm
        choices={choices}
        machine={machine}
        onMachineChange={setTarget}
        name={name}
        onNameChange={setName}
        {...rest}
      />
    </MachineScope>
  );
}

type FormProps = Omit<Props, "open" | "machines"> & {
  choices: MachineView[];
  machine: MachineView;
  onMachineChange: (machine: string) => void;
  name: string;
  onNameChange: (name: string) => void;
};

function NewWorkspaceForm({
  choices,
  machine,
  onMachineChange,
  name,
  onNameChange,
  onOpenChange,
  onCreated,
}: FormProps) {
  const formId = useId();
  const create = useCreateWorkspace((created) => {
    onOpenChange(false);
    onCreated(machine.id, created);
  });
  const setup = useSetup(machine);
  const pending = create.isPending || setup.saving;
  const ready = name.trim() !== "" && setup.ready;
  const submit = async () => {
    if (!ready || pending) return;
    if (await setup.save()) create.mutate(name.trim());
  };
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="新しいワークスペース"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={!ready} loading={pending}>
            作成
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField
          label="名前"
          data-autofocus
          autoComplete="off"
          value={name}
          error={create.isError ? errorMessage(create.error) : undefined}
          onChange={(e) => {
            onNameChange(e.target.value);
            if (create.isError) create.reset();
          }}
        />
        {choices.length > 1 && (
          <RadioGroup
            label="作成先の PC"
            options={choices.map((m) => ({ value: m.id, label: machineName(m) }))}
            value={machine.id}
            onValueChange={(id) => {
              create.reset();
              setup.reset();
              onMachineChange(id);
            }}
            disabled={pending}
          />
        )}
        {setup.fields}
      </form>
    </Dialog>
  );
}

// 手元以外の PC(WSL など)は、置き場所がまだ決まっていないことがある。そのときは欄を出し、作る前に保存する。
// 手元の PC は、起動したときの設定画面で決まっているので確かめない
function useSetup(machine: MachineView) {
  const settings = useSettings({ enabled: !isLocal(machine) });
  const suggestion = useSuggestedRepoRoot({ enabled: settings.data?.ready === false });
  // 変えるまでは null で、保存されている値を出す
  const [edited, setEdited] = useState<Locations | null>(null);
  const locations = edited ?? {
    repoRoots: settings.data?.repoRoots ?? [],
    workspaceRoot: settings.data?.workspaceRoot ?? "",
  };
  const needed = !isLocal(machine) && settings.data?.ready === false;
  const locationsReady = useLocationsReady(needed ? locations : { repoRoots: [], workspaceRoot: "" });
  const save = useSaveLocations({ refreshOnError: false });
  const reset = () => {
    setEdited(null);
    save.reset();
  };

  let fields: ReactNode = null;
  if (needed) {
    fields = (
      <div className="flex flex-col gap-3">
        <p className="m-0 text-ink-sub">{machine.name} の置き場所がまだ決まっていません。</p>
        <LocationsFields
          value={locations}
          onChange={(next) => {
            setEdited(next);
            if (save.isError) save.reset();
          }}
          suggestion={suggestion}
          createNote="保存時に作成します"
          disabled={save.isPending}
        />
        {save.isError && <ErrorText>{errorMessage(save.error)}</ErrorText>}
      </div>
    );
  } else if (!isLocal(machine) && !settings.data) {
    fields = settings.isError ? (
      <ErrorState
        message={errorMessage(settings.error)}
        onRetry={() => void settings.refetch()}
        retrying={settings.isFetching}
      />
    ) : (
      <div className="flex justify-center text-ink-sub">
        <Spinner />
      </div>
    );
  }
  return {
    fields,
    ready: isLocal(machine) || (needed ? locationsReady : settings.data !== undefined),
    saving: save.isPending,
    // 決める必要があれば保存する。作ってよければ true
    save: async () => {
      if (!needed) return true;
      try {
        await save.mutateAsync(locations);
        return true;
      } catch {
        // 理由は欄の下に出す
        return false;
      }
    },
    reset,
  };
}
