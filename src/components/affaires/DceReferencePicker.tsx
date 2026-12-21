import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ReferenceChoice } from "@/lib/affaires/dce-offer-references";
import {
  BASIS_TITLE,
  completeReference,
  freezeReference,
  referenceLabel,
  referenceProblem,
} from "@/lib/estimates/offer-basis";
import { searchText } from "./dce-presentation";

type Filter = "Principales" | "Tout le dossier" | "Sélection";

export function DceReferencePicker({
  initial,
  previous,
  version,
  url,
  busy,
  error,
  close,
  save,
}: {
  initial: ReferenceChoice[];
  previous: string[];
  version: number;
  url: (row: ReferenceChoice) => string | undefined;
  busy: boolean;
  error: string;
  close: () => void;
  save: (references: string[]) => void;
}) {
  const [choices, setChoices] = useState(initial);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(
    previous.length ? "Sélection" : initial.some((row) => row.principal) ? "Principales" : "Tout le dossier",
  );
  const selected = choices.filter((row) => row.checked);
  const missing = selected.filter((row) => !completeReference(row)).length;
  const references = missing ? [] : selected.map(freezeReference);
  const same = !missing && JSON.stringify(previous) === JSON.stringify(references);
  const filters = {
    Principales: choices.filter((row) => row.principal),
    "Tout le dossier": choices,
    Sélection: selected,
  };
  const search = searchText(query.trim());
  const visible = filters[filter].filter((row) => searchText(row.name).includes(search));
  const update = (row: ReferenceChoice, patch: Partial<ReferenceChoice>) =>
    setChoices((current) => current.map((item) => (item === row ? { ...item, ...patch } : item)));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent size="xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {BASIS_TITLE} · V{version}
          </DialogTitle>
          <DialogDescription>
            Cochez les pièces qui font foi pour le client. Vérifiez les indices et les dates sur les originaux. Le
            tri du dossier et les précisions du devis restent inchangés.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(filters) as Filter[]).map((label) => (
            <Button
              type="button"
              key={label}
              size="sm"
              aria-pressed={filter === label}
              variant={filter === label ? "primary" : "outline"}
              onClick={() => {
                setFilter(label);
                setQuery("");
              }}
            >
              {label} ({filters[label].length})
            </Button>
          ))}
          <Input
            type="search"
            className="min-w-40 flex-1"
            aria-label="Rechercher une référence"
            placeholder="Nom du fichier…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <ul className="h-[48dvh] min-h-40 divide-y divide-border overflow-y-auto rounded-control border border-border">
          {visible.map((row) => (
            <li key={row.marker + row.name} className="space-y-2 p-4">
              <div className="flex flex-wrap items-start gap-2">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 font-semibold">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={row.checked}
                    disabled={busy}
                    onChange={(event) => update(row, { checked: event.target.checked })}
                  />
                  <span className="whitespace-pre-wrap wrap-anywhere">{row.name}</span>
                </label>
                {url(row) && (
                  <a className="text-primary underline" href={url(row)} target="_blank" rel="noopener noreferrer">
                    Original{row.index !== undefined && " n° " + (row.index + 1)}
                  </a>
                )}
              </div>
              {row.checked && (
                <>
                  <div className="flex flex-wrap items-end gap-4 pl-6">
                    <label>
                      Indice
                      <Input
                        className="w-36"
                        value={row.revision}
                        placeholder="À compléter"
                        maxLength={64}
                        disabled={busy}
                        onChange={(event) => update(row, { revision: event.target.value })}
                      />
                    </label>
                    <label>
                      Date du document
                      <Input
                        type="date"
                        value={row.date}
                        disabled={busy}
                        onChange={(event) => update(row, { date: event.target.value })}
                      />
                    </label>
                    <span className="pb-2 text-xs text-muted-foreground">{row.hint}</span>
                  </div>
                  {completeReference(row) ? (
                    <p className="pl-6 text-xs whitespace-pre-wrap wrap-anywhere">{referenceLabel(row)}</p>
                  ) : (
                    <p className="pl-6 text-xs text-danger">{referenceProblem(row)}</p>
                  )}
                </>
              )}
            </li>
          ))}
          {!visible.length && <li className="p-4 text-muted-foreground">Aucune pièce dans cette vue.</li>}
        </ul>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <DialogFooter>
          <p role="status" className="mr-auto">
            {missing
              ? `À compléter dans la sélection (${missing})`
              : same && previous.length
                ? "La liste correspond au devis."
                : `Pièces à citer (${selected.length})`}
          </p>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            {same ? "Fermer la liste" : "Annuler"}
          </Button>
          {!same && (
            <Button type="button" disabled={busy || !!missing} onClick={() => save(references)}>
              {selected.length
                ? "Valider la base dans le devis V" + version
                : "Retirer les références du devis V" + version}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
