import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { endpoint, sameSelection, type Dossier, type Selection } from "@/lib/affaires/dce-client";
import { buildTriage, propose, type Decision } from "@/lib/affaires/dce-triage";
import { counts, presentRow } from "./dce-presentation";
import { DceMethod, DceSummary } from "./DceSummary";
import { DceReview } from "./DceReview";
import type { DceNavigation } from "./DceWorkspace";

// Preserve native find-in-page in the collapsed disclosure. Its thousands
// of original links do not depend on the current text field or lot choices.
const Originals = memo(function Originals({ project, id, files }: { project: string } & Pick<Dossier, "id" | "files">) {
  return (
    <Disclosure label="Originaux" count={files.length}>
      <div className="mt-2 max-h-64 space-y-2 overflow-auto">
        {files.map((file, i) => (
          <a
            key={i}
            className="block wrap-anywhere underline"
            href={endpoint(project) + "?id=" + id + "&index=" + i}
            download
          >
            {file.path}
          </a>
        ))}
      </div>
    </Disclosure>
  );
});

export function DceSelection({
  project,
  dossier,
  disabled,
  submit,
  view,
  navigate,
}: DceNavigation & {
  project: string;
  dossier: Dossier;
  disabled: boolean;
  submit: (v: Selection) => void;
}) {
  const { files, signals, choice, id } = dossier;
  const [priorNames] = useState(() => choice?.lots ??
    (dossier.legacy ? buildTriage(files, signals).lots.map(l => l.name) : []));
  const { rows, lots: detected } = useMemo(() => buildTriage(files, signals, priorNames), [files, signals, priorNames]);
  // Enrichment can split one trade across several lots. Keep the old scope
  // selectable with its original source, without selecting any of its successors.
  const [initialLots] = useState(detected);
  const lots = useMemo(() => {
    if (initialLots === detected) return detected;
    const current = new Set(detected.map(lot => lot.name));
    const previous = initialLots.filter(lot => !current.has(lot.name)).map(lot => ({
      ...lot, reason: "Lecture précédente · rattachement à vérifier", suggested: false,
    }));
    return [...detected, ...previous];
  }, [detected, initialLots]);
  const lotNames = useMemo(() => new Set(lots.map(lot => lot.name)), [lots]);
  const [selected, setSelected] = useState(
    () => choice?.lots.filter(name => lotNames.has(name)) ?? lots.filter((l) => l.suggested).map((l) => l.name),
  );
  const checkedLots = useMemo(() => new Set(selected), [selected]);
  const [extra, setExtra] = useState(
    () => choice?.lots.filter((name) => !lotNames.has(name)).join(", ") ?? "",
  );

  const [selection, setSelection] = useState<Selection | undefined>(choice);
  const [editing, setEditing] = useState(!choice);
  const active = useMemo(() => {
    const names = new Set([...selected, ...extra.split(",").map(s => s.trim()).filter(Boolean)]);
    // A formerly detected scope may now appear under “Autres lots”. Reuse the
    // exact order of the draft or receipt so validation never resets its decisions.
    for (const previous of [selection?.lots, choice?.lots]) {
      if (previous?.length === names.size && previous.every(name => names.has(name))) return previous;
    }
    return [...names];
  }, [selected, extra, selection?.lots, choice?.lots]);
  const scope = selection?.lots ?? active;
  const overview = view === "overview";
  // A file's display name and search keys are needed only in the review.
  const presented = useMemo(
    () => editing ? [] : rows.map(row => presentRow(row, scope)),
    [editing, rows, scope],
  );
  const values = selection?.decisions ?? (overview ? rows.map(row => propose(row, scope)[0]) : []);
  const stats = counts(values);
  const invalid = active.length > 20 || active.some((s) => s.length > 160);
  const mismatch = selection && JSON.stringify(selection.lots) !== JSON.stringify(active);
  const volume = files.reduce((sum, f) => sum + f.size, 0) / 1024 ** 2;
  const saved = choice && selection && sameSelection(selection, choice) ? choice : undefined;
  const panel = useRef<HTMLFieldSetElement>(null);
  const step = overview ? "summary" : editing ? "lots" : "review";
  const previous = useRef(step);
  useLayoutEffect(() => {
    if (previous.current === step) return;
    previous.current = step;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView?.({ block: "start" });
  }, [step]);
  const [history, setHistory] = useState<Decision[][]>([]);
  function validate() {
    if (!selection || mismatch) {
      setSelection({
        lots: active,
        decisions:
          choice && JSON.stringify(choice.lots) === JSON.stringify(active)
            ? choice.decisions
            : rows.map((row) => propose(row, active)[0]),
      });
      setHistory([]);
    }
    setEditing(false);
  }
  return (
    <fieldset
      ref={panel}
      tabIndex={-1}
      disabled={disabled}
      className="mb-4 min-w-0 scroll-mt-24 rounded-card border border-border bg-surface px-4 py-2 text-sm sm:px-6 sm:pt-4"
    >
      <legend className="sr-only">Dossier de consultation</legend>
      {overview ? (
        <DceSummary
          stats={stats}
          lots={scope}
          total={files.length}
          proposed={!selection}
          saved={saved ? (saved.finished ? "added" : "interrupted") : undefined}
          open={() => {
            if (selection) setEditing(false);
            navigate("dossier");
          }}
        />
      ) : (
        <>
          <Button className="mb-2" type="button" variant="link" onClick={() => navigate("overview")}>
            <ArrowLeft aria-hidden />
            Vue d’ensemble
          </Button>
          {saved && !saved.finished && (
            <p className="mb-2 text-warning" role="status">
              Ajout interrompu. Validez la même sélection pour reprendre.
            </p>
          )}
          {editing && (
            <div className="space-y-4 pb-4">
              <h2 className="text-xl font-semibold">Quels lots souhaitez-vous chiffrer ?</h2>
              <p className="text-muted-foreground">
                {files.length} fichiers · Les lots numérotés sont proposés en priorité. À défaut, les pièces
                écrites orientent la sélection.
              </p>
              <Originals project={project} id={id} files={files} />
              {lots.map((l) => (
                <label key={l.name} className="flex min-w-0 items-start gap-4 border-t border-border pt-4">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0 accent-primary"
                    checked={checkedLots.has(l.name)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked ? [...selected, l.name] : selected.filter((s) => s !== l.name),
                      )
                    }
                  />
                  <span className="min-w-0 wrap-anywhere">
                    <strong>{l.name}</strong> · {l.count} {l.count === 1 ? "pièce" : "pièces"}
                    <span className="block text-sm text-muted-foreground">
                      {l.reason} · <i>{l.source.split("/").at(-1)}</i>
                    </span>
                  </span>
                </label>
              ))}
              <label className="block">
                Autres lots, séparés par des virgules
                <Input size="sm" value={extra} onChange={(e) => setExtra(e.target.value)} />
              </label>
              {invalid && <p role="alert">Maximum 20 lots de 160 caractères chacun.</p>}

              {mismatch && (
                <p className="text-warning" role="status">
                  Changer de lots remplace le tri en cours. Les pièces déjà ajoutées sont conservées.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={!active.length || invalid} onClick={validate}>
                  Valider les lots
                </Button>
                {selection && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setSelected(selection.lots.filter(name => lotNames.has(name)));
                      setExtra(
                        selection.lots.filter((name) => !lotNames.has(name)).join(", "),
                      );
                      setEditing(false);
                    }}
                  >
                    Annuler
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
      {selection && !editing && (
        <div hidden={overview}>
          <DceReview
            active={!overview}
            project={project}
            id={id}
            rows={presented}
            selection={selection}
            stats={stats}
            onEdit={() => setEditing(true)}
            onChange={(decisions) => {
              setHistory([...history.slice(-19), selection.decisions]);
              setSelection({ ...selection, decisions });
            }}
            undo={
              history.length
                ? () => {
                    setSelection({ ...selection, decisions: history[history.length - 1] });
                    setHistory(history.slice(0, -1));
                  }
                : undefined
            }
            submit={() => submit({ lots: selection.lots, decisions: selection.decisions })}
          />
        </div>
      )}
      <div className="border-t border-border">
        <DceMethod volume={volume} extracts={signals.filter((s) => s.reading === "excerpt").length} />
      </div>
    </fieldset>
  );
}
