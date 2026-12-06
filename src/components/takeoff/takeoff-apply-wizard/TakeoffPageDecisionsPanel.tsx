"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NumberedItems, type NumberedItem } from "@/components/ui/numbered-items";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  TAKEOFF_PAGE_KEEP_BOTH_REASON_LABELS,
  TAKEOFF_PAGE_NOTE_MAX,
  type TakeoffPageReplacementResponse,
} from "@/lib/takeoff/page-replacement-contracts";

import {
  confirmationControls,
  resolveConfirmation,
  setConfirmationControl,
  setPageNote,
  type ConfirmationControl,
  type ConfirmationDraft,
  type ResolvedLine,
} from "./page-decisions";
import { dpgfChange, dpgfFall } from "./dpgf-outcome-text";
import { formatTakeoffQuantity } from "./shared";
import { plural } from "@/lib/text/plural";

// TI-682 lot D, PR 2: « Pages déjà au devis », at the application's confirmation. Codex review of 708c7fbf: the screen is
// organised as the database decides. Each page re-measured is decided once (replace its earlier measure, recommended, or
// keep both with a reason); then each earlier estimate line is shown once, with the pages it carries, the quantity it
// will hold and its own choices; then each new line once, with the line it replaces. Every control is read from
// `confirmationControls` and writes one place of the draft: what the screen shows is what is sent.

export const PAGE_DECISIONS_TITLE = "Pages déjà au devis";

const dateFormat = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
const quantity = (value: number | null) => (value === null ? "—" : formatTakeoffQuantity(value));

type Job = TakeoffPageReplacementResponse["jobs"][number];

function earlierLabel(jobIds: readonly string[], jobs: ReadonlyMap<string, Job>) {
  return jobIds.map((id) => {
    const job = jobs.get(id);
    if (!job) return "un autre métré";
    const date = new Date(job.created_at);
    return `le métré du ${Number.isNaN(date.getTime()) ? "—" : dateFormat.format(date)}${job.level ? ` (niveau ${job.level})` : ""}`;
  }).join(" et ");
}

const ROLE_LABELS: Record<ResolvedLine["pages"][number]["role"], string> = {
  replaced: "remplacée", part: "remesurée sans ligne qui la remplace", kept_both: "gardée (garder les deux)",
  vanished: "remesurée, ligne absente", dpgf: "ligne DPGF",
};

function outcomeText(entry: ResolvedLine) {
  switch (entry.state) {
    case "updated": {
      const shown = entry.after ?? entry.measured;
      if (shown === null) return `${quantity(entry.before)} → à décider`;
      const change = `${quantity(entry.before)} → ${quantity(shown)}`
        + (entry.before !== null && shown !== entry.before ? ` (${shown > entry.before ? "+" : ""}${quantity(shown - entry.before)})` : "");
      // A quantity changed by hand, not chosen yet: both outcomes, nothing decided.
      return entry.after === null ? `${change} avec la nouvelle mesure, ou ${quantity(entry.before)} en gardant la vôtre : à choisir` : change;
    }
    case "vanished":
      return entry.vanished === "remove" ? `${quantity(entry.before)} → retirée du devis` : entry.vanished === "keep" ? `${quantity(entry.before)}, gardée` : `${quantity(entry.before)} → à décider`;
    case "kept":
      return `${quantity(entry.before)}, gardée avec ses pages`;
    case "dpgf":
      // TI-682 D4: what it will hold, the takeoffs it keeps summed; a fall says why and where the page's measure went.
      return entry.dpgf ? dpgfFall(entry.dpgf) ?? `${dpgfChange(entry.dpgf)}, ligne DPGF (somme des métrés qu’elle garde)`
        : `${quantity(entry.before)}, ligne DPGF`;
  }
}

export function TakeoffPageDecisionsPanel({ proposal, error, loading, draft, disabled, onDraftChange, onRetry }: Readonly<{
  proposal: TakeoffPageReplacementResponse | null;
  error: string | null;
  loading: boolean;
  draft: ConfirmationDraft | null;
  disabled: boolean;
  onDraftChange: (draft: ConfirmationDraft) => void;
  /** Reads the proposal again after a failed read (the confirmation waits for it). */
  onRetry: () => void;
}>) {
  if (error) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-4 text-sm text-danger">
        <p className="min-w-0">{error}</p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={disabled}>Réessayer</Button>
      </div>
    );
  }
  if (loading && !proposal) return <p className="text-sm text-muted-foreground">Lecture des pages déjà au devis…</p>;
  if (!proposal || proposal.pages.length === 0 || !draft) return null;
  const jobs = new Map(proposal.jobs.map((job) => [job.id, job]));
  const resolution = resolveConfirmation(proposal, draft);
  const controls = new Map(confirmationControls(resolution).map((control) => [control.id, control]));
  const set = (control: ConfirmationControl | undefined, value: unknown) => {
    if (control) onDraftChange(setConfirmationControl(draft, control, value));
  };
  const titles = new Map(proposal.lines.map((line) => [line.id, line.title]));
  const vanished = resolution.lines.filter((entry) => entry.state === "vanished");
  const setAllVanished = (value: "remove" | "keep") => {
    let next = draft;
    for (const entry of vanished) {
      const control = controls.get(`vanished:${entry.line.id}`);
      if (control) next = setConfirmationControl(next, control, value);
    }
    onDraftChange(next);
  };

  // The decisions to make before the send: one numbered point per page measured again, its choices under its sentence.
  const pagePoints: NumberedItem[] = resolution.pages.map(({ page, choice, label, advice, recommended }) => {
    const decision = controls.get(`page:${page.key}`);
    const reason = controls.get(`reason:${page.key}`);
    const keepBoth = decision?.options.find((option) => option.value === "keep_both");
    const settled = advice.length === 0 && (choice.decision === "replace" || (choice.decision === "keep_both" && !!choice.reason));
    return {
      id: page.key,
      title: label,
      tag: advice.length > 0 ? <Badge variant="danger">Bloquant</Badge>
        : settled ? <Badge variant="success">Tranché</Badge> : <Badge variant="warning">À trancher</Badge>,
      sentence: `Déjà au devis par ${earlierLabel(page.earlier_job_ids, jobs)}, ${plural(page.lines.length, "ligne")}.`,
      // The whole item is the page's group: its title and what holds it are read, and found, with its decision.
      bodyProps: { role: "group", "aria-label": `Page ${label}` },
      action: (
            <div className="m-0 flex w-full min-w-0 flex-col gap-2 border-0 p-0 pt-1">
              <div role="radiogroup" aria-label={`Mesure de ${label}`} className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input type="radio" name={`takeoff-page-${page.key}`} value="replace" checked={choice.decision === "replace"} disabled={disabled}
                    onChange={() => set(decision, "replace")} />
                  {/* Recommended only where replacing can be confirmed on the page. */}
                  {recommended ? "Remplacer la mesure précédente (recommandé)" : "Remplacer la mesure précédente"}
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name={`takeoff-page-${page.key}`} value="keep_both" checked={choice.decision === "keep_both"}
                    disabled={disabled || Boolean(keepBoth?.disabled)} onChange={() => set(decision, "keep_both")} />
                  Garder les deux
                </label>
              </div>
              {keepBoth?.disabled ? <p className="text-xs text-muted-foreground">Garder les deux n’est pas possible : {keepBoth.disabled}.</p> : null}
              {reason && reason.kind === "reason" ? (
                <div className="space-y-2">
                  <label className="block text-sm">
                    <span className="mb-1 block font-medium">Motif</span>
                    <NativeSelect aria-label={`Motif pour ${label}`} value={reason.value ?? ""} disabled={disabled}
                      onChange={(event) => set(reason, event.target.value || null)}>
                      <option value="">Choisir un motif…</option>
                      {reason.options.flatMap((option) => (option.value ? [<option key={option.value} value={option.value}>{TAKEOFF_PAGE_KEEP_BOTH_REASON_LABELS[option.value]}</option>] : []))}
                    </NativeSelect>
                  </label>
                  {choice.reason === "complementary_scope" ? (
                    <label className="block text-sm">
                      <span className="mb-1 block font-medium">Ce que la mesure ajoute</span>
                      <Textarea aria-label={`Périmètre complémentaire pour ${label}`} value={choice.note} maxLength={TAKEOFF_PAGE_NOTE_MAX} disabled={disabled}
                        onChange={(event) => onDraftChange(setPageNote(draft, page.key, event.target.value))} />
                    </label>
                  ) : null}
                  <p className="text-xs text-muted-foreground">Les deux mesures de cette page resteront au devis, et le motif sera gardé avec le métré.</p>
                </div>
              ) : null}
              {page.ambiguous_document ? (
                <p className="text-xs text-muted-foreground">Deux plans de même nom sont au devis sur cette page : une ligne qui ne connaît que le nom de son plan n’en remplace aucune.</p>
              ) : null}
              {advice.map((entry) => (
                <div key={entry.text} className="space-y-1 text-xs font-medium text-warning">
                  <p role="status">{entry.text}</p>
                  {entry.exits.length > 0 ? (
                    <ul aria-label={`Pour débloquer ${label}`} className="list-disc space-y-1 pl-6">
                      {entry.exits.map((exit) => <li key={exit}>{exit}</li>)}
                    </ul>
                  ) : null}
                </div>
              ))}
            </div>
      ),
    };
  });

  return (
    <section aria-label={PAGE_DECISIONS_TITLE} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-xs font-semibold text-foreground">{PAGE_DECISIONS_TITLE}</h3>
        <p className="m-0 text-sm text-muted-foreground">
          Ces pages sont déjà au devis par un autre métré. {resolution.introduction.text}
        </p>
      </div>

      <NumberedItems label="Pages remesurées" items={pagePoints} />

      <div className="flex flex-col gap-2">
        <h4 className="m-0 text-xs font-semibold text-foreground">Lignes du devis sur ces pages</h4>
        <ul aria-label="Lignes du devis sur ces pages" className="m-0 flex list-none flex-col p-0 text-sm">
          {resolution.lines.map((entry) => {
            const take = controls.get(`take:${entry.line.id}`);
            const removal = controls.get(`vanished:${entry.line.id}`);
            const removeOption = removal?.options.find((option) => option.value === "remove");
            return (
              <li key={entry.line.id} aria-label={entry.line.title} className="space-y-1 border-t border-border-subtle py-2 first:border-t-0">
                <div>
                  <span className="font-medium">{entry.line.title}</span> : {outcomeText(entry)}
                  {entry.state === "updated" ? <span className="text-muted-foreground"> — titre, prix et catégorie gardés</span> : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  {entry.pages.map((page) => `${page.label} : ${ROLE_LABELS[page.role]}`).join(" · ")}
                  {entry.newLineIds.length > 0 ? ` · remplacée par ${plural(entry.newLineIds.length, "ligne")} du nouveau métré` : ""}
                </p>
                {take && take.kind === "take" ? (
                  <div role="radiogroup" aria-label={`Quantité de ${entry.line.title}`} className="flex flex-wrap gap-4 pl-2 text-xs">
                    <span className="text-foreground-secondary">Quantité modifiée à la main :</span>
                    <label className="flex items-center gap-1">
                      <input type="radio" name={`take-${entry.line.id}`} checked={take.value === "new"} disabled={disabled} onChange={() => set(take, "new")} />
                      Prendre la nouvelle mesure
                    </label>
                    <label className="flex items-center gap-1">
                      <input type="radio" name={`take-${entry.line.id}`} checked={take.value === "keep_mine"} disabled={disabled} onChange={() => set(take, "keep_mine")} />
                      Garder ma quantité ({quantity(entry.before)})
                    </label>
                  </div>
                ) : null}
                {entry.pages.filter((page) => page.role === "part").map((page) => {
                  const part = controls.get(`part:${entry.line.id}:${page.key}`);
                  return part ? (
                    <label key={page.key} className="flex flex-wrap items-center gap-2 pl-2 text-xs">
                      <span>Sa part de {page.label}, que le nouveau métré n’a plus :</span>
                      <NativeSelect aria-label={`Part de ${page.label} pour ${entry.line.title}`} wrapperClassName="w-auto" size="sm"
                        value={part.value ?? ""} disabled={disabled} onChange={(event) => set(part, event.target.value || null)}>
                        <option value="" disabled>Choisir…</option>
                        <option value="drop">La retirer</option>
                        <option value="keep">La garder</option>
                      </NativeSelect>
                    </label>
                  ) : null;
                })}
                {removal && removal.kind === "vanished" ? (
                  <div className="flex flex-wrap items-center gap-2 pl-2 text-xs">
                    <span>Le nouveau métré n’a plus cette ligne :</span>
                    <NativeSelect aria-label={`Choix pour ${entry.line.title}`} wrapperClassName="w-auto" size="sm" value={removal.value ?? ""} disabled={disabled}
                      onChange={(event) => set(removal, event.target.value || null)}>
                      <option value="" disabled>Choisir…</option>
                      <option value="remove" disabled={Boolean(removeOption?.disabled)}>Retirer du devis</option>
                      <option value="keep">Garder</option>
                    </NativeSelect>
                    {removeOption?.disabled ? <span className="text-muted-foreground">Retirer n’est pas possible : {removeOption.disabled}.</span> : null}
                  </div>
                ) : null}
                {entry.missing.length > 0 ? <p role="status" className="text-xs font-medium text-warning">{entry.missing.join(" ")}</p> : null}
              </li>
            );
          })}
        </ul>
        {vanished.length > 1 ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setAllVanished("remove")}>
              Retirer les {plural(vanished.length, "ligne")} absentes (quand c’est possible)
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setAllVanished("keep")}>
              Garder les {plural(vanished.length, "ligne")} absentes
            </Button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <h4 className="m-0 text-xs font-semibold text-foreground">Lignes du nouveau métré</h4>
        <ul aria-label="Lignes du nouveau métré" className="space-y-1 text-sm">
          {resolution.newLines.map((entry) => {
            const pair = controls.get(`pair:${entry.newLine.id}`);
            const pages = entry.pageKeys.map((key) => resolution.pages.find((page) => page.page.key === key)!.label);
            return (
              <li key={entry.newLine.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  {entry.newLine.designation} — {quantity(entry.newLine.quantity)} {entry.newLine.unit}
                  <span className="text-xs text-muted-foreground"> ({pages.join(", ")})</span>
                </span>
                {pair && pair.kind === "pair" ? (
                  <NativeSelect aria-label={`Remplace, pour ${entry.newLine.designation}`} wrapperClassName="w-auto" size="sm"
                    value={pair.value ?? ""} disabled={disabled || Boolean(pair.disabled)} onChange={(event) => set(pair, event.target.value || null)}>
                    <option value="">Ajouter une ligne</option>
                    {pair.options.flatMap((option) => (option.value ? [<option key={option.value} value={option.value} disabled={Boolean(option.disabled)}>Remplace « {titles.get(option.value)} »</option>] : []))}
                  </NativeSelect>
                ) : null}
                {pair && pair.kind === "pair" && pair.disabled ? <span className="w-full text-xs text-muted-foreground">{pair.disabled === "aucune ligne précédente de même unité sur ses pages remplacées" ? "Ajoutée : aucune ligne précédente de même unité sur ses pages remplacées." : `Rattachement ${pair.disabled}.`}</span> : null}
              </li>
            );
          })}
        </ul>
      </div>
      {proposal.unidentified_count > 0 ? (
        <p className="text-xs text-muted-foreground">{plural(proposal.unidentified_count, "ligne")} de ce métré sans plan ni page : non comparée{proposal.unidentified_count > 1 ? "s" : ""}.</p>
      ) : null}
    </section>
  );
}
