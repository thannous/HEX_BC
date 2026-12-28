import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  doorTableColumnLabels, type DoorTableField, type DoorTableKind, type DoorTableSelection, type DoorTableSheetChoice,
} from "@/lib/takeoff/door-schedule-import";

type Draft = Omit<DoorTableSelection, "mapping"> & {
  selected: boolean;
  custom: boolean;
  mapping: NonNullable<DoorTableSelection["mapping"]>;
};

export function DoorTableImportSettings({ kind, choices, busy, onApply }: {
  kind: DoorTableKind;
  choices: DoorTableSheetChoice[];
  busy: boolean;
  onApply: (selection: DoorTableSelection[]) => void;
}) {
  const id = useId();
  const [drafts, setDrafts] = useState<Draft[]>(() => choices.map((choice) => ({
    sheet: choice.sheet,
    selected: choice.selected,
    custom: false,
    mapping: { columns: choice.suggested, firstDataRow: choice.firstDataRow },
  })));
  const [error, setError] = useState(false);
  const fields = Object.entries(doorTableColumnLabels(kind)) as [DoorTableField, string][];
  function update(index: number, draft: Draft) {
    setDrafts((current) => current.map((entry, position) => position === index ? draft : entry));
    setError(false);
  }
  function apply() {
    const selected = drafts.filter((entry) => entry.selected);
    setError(!selected.length);
    if (selected.length) onApply(selected.map(({ sheet, custom, mapping }) => ({ sheet, mapping: custom ? mapping : undefined })));
  }
  return (
    <Disclosure label={choices[0]?.sheet === null ? "Choisir les colonnes" : "Choisir les feuilles et les colonnes"}
      contentClassName="space-y-2 pt-2 text-sm">
      {drafts.map((draft, index) => {
        const choice = choices[index]!;
        return (
          <fieldset key={draft.sheet ?? ""} disabled={busy} className="space-y-2 rounded-control border border-border p-2">
            <legend>{draft.sheet ?? "Tableau CSV"}</legend>
            {draft.sheet !== null && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={draft.selected}
                  onChange={(event) => update(index, { ...draft, selected: event.currentTarget.checked })} />
                Importer cette feuille
              </label>
            )}
            {draft.selected && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={draft.custom}
                  onChange={(event) => update(index, { ...draft, custom: event.currentTarget.checked })} />
                Choisir les colonnes à la main
              </label>
            )}
            {draft.selected && draft.custom && (
              <>
                <label className="block">
                  Première ligne de données
                  <Input type="number" min={choice.firstRow} max={choice.lastRow} value={draft.mapping.firstDataRow || ""}
                    onChange={(event) => update(index, {
                      ...draft, mapping: { ...draft.mapping, firstDataRow: Number(event.currentTarget.value) },
                    })} />
                </label>
                {fields.map(([field, label]) => {
                  const inputId = `${id}-${index}-${field}`;
                  return (
                    <div key={field}>
                      <label htmlFor={inputId} className="capitalize">{label}</label>
                      <NativeSelect id={inputId} value={draft.mapping.columns[field] ?? ""} onChange={(event) => {
                        const columns = { ...draft.mapping.columns };
                        if (event.currentTarget.value === "") delete columns[field];
                        else columns[field] = Number(event.currentTarget.value);
                        update(index, { ...draft, mapping: { ...draft.mapping, columns } });
                      }}>
                        <option value="">Aucune colonne</option>
                        {choice.columns.map((column) => <option key={column.index} value={column.index}>{column.label}</option>)}
                      </NativeSelect>
                    </div>
                  );
                })}
              </>
            )}
          </fieldset>
        );
      })}
      <Button size="sm" variant="outline" type="button" disabled={busy} onClick={apply}>Appliquer à l&apos;import</Button>
      {error && <p role="alert">Sélectionnez au moins une feuille.</p>}
    </Disclosure>
  );
}
