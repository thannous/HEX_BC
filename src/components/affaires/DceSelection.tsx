import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { endpoint, sameSelection, saveDceDraft, type Dossier, type Selection, type Triage } from "@/lib/affaires/dce-client";
import { buildTriage, prioritizeCopies, propose } from "@/lib/affaires/dce-triage";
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
  reloadTriage,
  disabled,
  submit,
  view,
  navigate,
}: DceNavigation & {
  project: string;
  dossier: Dossier;
  reloadTriage?: () => Promise<void>;
  disabled: boolean;
  submit: (v: Selection) => void;
}) {
  const { files, signals, choice, id } = dossier;
  const restored = dossier.draft ?? choice;
  const [priorNames] = useState(() => restored?.lots ??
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
    () => restored?.lots.filter(name => lotNames.has(name)) ?? lots.filter((l) => l.suggested).map((l) => l.name),
  );
  const checkedLots = useMemo(() => new Set(selected), [selected]);
  const [extra, setExtra] = useState(
    () => restored?.lots.filter((name) => !lotNames.has(name)).join(", ") ?? "",
  );

  const [selection, setSelection] = useState<Triage | undefined>(() => {
    if (dossier.draft) {
      const { lots, decisions, confirmed } = dossier.draft;
      return { lots, decisions, confirmed };
    }
    if (!choice) return undefined;
    // Older receipts do not track explicit clicks. Preserve overrides of the
    // original proposal if the user later changes the lot selection.
    // Older receipts required manual review of every copy, and possibly the
    // first file too (e.g. indices with identical contents). Keep the whole group.
    const originals = new Set(rows.flatMap(row => row.copy === undefined ? [] : [row.copy]));
    const confirmed = rows.flatMap((row, i) =>
      row.copy !== undefined || originals.has(i) || propose(row, choice.lots)[0] !== choice.decisions[i] ? [i] : [],
    );
    return { lots: choice.lots, decisions: choice.decisions, confirmed };
  });
  const [editing, setEditing] = useState(!restored);
  const [revision, setRevision] = useState(dossier.draft?.revision ?? 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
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
  const ranked = useMemo(() => prioritizeCopies(rows, scope, selection?.decisions), [rows, scope, selection]);
  // A file's display name and search keys are needed only in the review.
  const formatted = useMemo(
    () => editing ? [] : rows.map(row => presentRow(row, scope)),
    [editing, rows, scope],
  );
  const presented = useMemo(() => {
    if (editing || !selection) return [];
    const manual = new Set(selection.confirmed);
    return ranked.map((row, i) => {
      const item = row === rows[i] ? formatted[i] : presentRow(row, scope);
      if (row.copy === undefined || !manual.has(row.copy) || selection.decisions[row.copy] !== "keep")
        return item;
      return { ...item, retainedBy: row.copy };
    });
  }, [editing, selection, ranked, rows, formatted, scope]);
  const values = selection?.decisions ?? (overview ? ranked.map(row => propose(row, scope)[0]) : []);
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
  const [history, setHistory] = useState<Triage[]>([]);
  async function save(next: Triage) {
    if (writing.current || disabled) return false;
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const version = await saveDceDraft(project, id, choice?.receipt ?? null, revision, next);
      setRevision(version);
      setSelection(next);
      return true;
    } catch (reason) {
      setError(reason instanceof Error && !(reason instanceof TypeError) && reason.name !== "TimeoutError"
        ? reason.message : "Connexion interrompue. Réessayez.");
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  async function recover() {
    if (!reloadTriage || writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      await reloadTriage();
      setError("");
    } catch {
      setError("Impossible de recharger le tri. Réessayez.");
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  const alert = error && (
    <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-sm text-warning">
      Enregistrement non confirmé. {error}
      {reloadTriage && <Button type="button" size="sm" variant="outline" onClick={recover}>
        Recharger le tri enregistré
      </Button>}
    </div>
  );
  async function validate() {
    if (!selection || mismatch) {
      const confirmed = selection?.confirmed ?? [];
      const manual = new Set(confirmed);
      const previous = selection?.decisions.map((value, i) => manual.has(i) ? value : undefined);
      const decisions = prioritizeCopies(rows, active, previous).map((row, i) =>
        selection && manual.has(i) ? selection.decisions[i] : propose(row, active)[0],
      );
      if (!await save({ lots: active, decisions, confirmed })) return;
      setHistory([]);
    }
    setError("");
    setEditing(false);
  }
  return (
    <fieldset
      ref={panel}
      tabIndex={-1}
      disabled={disabled || saving}
      className="mb-4 min-w-0 scroll-mt-24 rounded-card border border-border bg-surface px-4 py-2 text-sm sm:px-6 sm:pt-4"
    >
      <legend className="sr-only">Dossier de consultation</legend>
      {alert}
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
                  Seules les propositions automatiques seront recalculées. Vos classements et les pièces déjà ajoutées sont conservés.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={!active.length || invalid} onClick={validate}>
                  {saving ? "Enregistrement…" : "Valider les lots"}
                </Button>
                {selection && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setError("");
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
            saving={saving}
            error={alert}
            recorded={revision > 0}
            stats={stats}
            onEdit={() => {
              setError("");
              setEditing(true);
            }}
            onChange={async (next) => {
              if (!await save(next)) return false;
              setHistory([...history.slice(-19), selection]);
              return true;
            }}
            undo={
              history.length
                ? async () => {
                    if (await save(history[history.length - 1])) setHistory(history.slice(0, -1));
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
