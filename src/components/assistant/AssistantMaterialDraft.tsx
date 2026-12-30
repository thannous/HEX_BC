"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";

import { loadAssistantMaterialTechnicians, saveAssistantMaterialFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import {
  MaterialLineReviewFields, quantityInput, validReviewQuantity, type MaterialLineField,
} from "@/components/material-requests/MaterialLineReviewFields";
import { materialRequestHref } from "@/components/material-requests/format";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ASSISTANT_MATERIAL_DRAFT_MAX_LINES, assistantMaterialSubmitSchema, type AssistantMaterialDraft as MaterialDraft,
  type AssistantMaterialSubmit as MaterialAttempt,
} from "@/lib/assistant/workflow-contract";
import type { AssistantWorkflowOwner } from "@/lib/assistant/workflow-server";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { announceMaterialRequestsChanged } from "@/lib/material-requests/changed";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

import { AssistantCard, AssistantCardButton, AssistantCardLink, AssistantCardNote, AssistantCardState } from "./AssistantCard";
import { initialKeptDraft, type DraftCorrection, type DraftRow, type KeptDraft as Kept } from "./material-draft-form";
import { forgetAttempt, materialReceiptKey, rememberAttempt, rememberedAttempt } from "./material-draft-receipt";

const SAVE_UNCONFIRMED = "L'enregistrement n'a pas été confirmé. Vous pouvez réessayer avec les mêmes informations.";
const FIELDS: ReadonlyArray<MaterialLineField | "quantity"> = [
  { key: "product_type", label: "Article", max: 200 }, "quantity", { key: "unit", label: "Unité", max: 20 },
  { key: "dimension", label: "Dimension", max: 80 },
];
/** The ui controls drawn in the chatbox's colours. */
const COMPOSER_CONTROLS = "[--border:var(--workbook-composer-border)] [--input:var(--workbook-composer-border)] [--border-strong:var(--workbook-composer-muted)] [--surface:var(--workbook-composer-surface)] [--surface-subtle:var(--workbook-composer-control)] [--foreground:var(--workbook-composer-text)] [--muted-foreground:var(--workbook-composer-muted)] [--subtle-foreground:var(--workbook-composer-muted)] [--primary:var(--workbook-composer-accent)] [--destructive:var(--workbook-composer-text)] [--danger:var(--workbook-composer-text)]";
const control = "h-8 px-2 text-sm";
/** A select keeps room on its end for its chevron. */
const selectControl = "h-8 ps-2 pe-8 text-sm";
const columns = "grid grid-cols-[minmax(0,1fr)_auto_2.5rem] items-baseline gap-x-2 @min-[28rem]:grid-cols-[minmax(0,1fr)_minmax(0,8rem)_auto_2.5rem]";

/** How a save ended: written where every drawing of the card reads it, even once the card that sent it is gone. */
type Outcome = Partial<Pick<Kept, "saved" | "attempt" | "recoveryStep" | "error">>;
/**
 * What the chatbox keeps for one card across its drawings (TI-744). `settle` records how a save ended and tells the card
 * drawn now, whichever drawing sent it.
 */
export type MaterialDraftMemory = {
  read(): unknown; write(value: Kept): void; settle?(outcome: Outcome): void; subscribe?(listener: () => void): () => void;
};

/** A size as the check compares it: case, spaces and the multiplication sign aside. */
function sizeKey(value: string | null | undefined) {
  return (value ?? "").normalize("NFC").toLowerCase().replaceAll("×", "x").replace(/\s+/gu, "");
}

/**
 * The doubt follows the value, not the typing: a quantity the request does not hold stays to check while the field
 * shows it (« 6 », « 6,0 »), however the member came back to it; another value, typed by the member, is theirs. Only the
 * gesture « Marquer la quantité vérifiée » lifts it with the value unchanged. An emptied or invalid quantity blocks the
 * save as incomplete, for its own reason.
 */
function quantityInDoubt(row: DraftRow) {
  return Boolean(row.line.quantity_doubtful) && quantityInput(row.quantity) === quantityInput(row.proposed);
}

/** The same rule for a size the request does not hold. An emptied size is no size: nothing to check. */
function dimensionInDoubt(row: DraftRow) {
  const size = sizeKey(row.line.dimension);
  return row.dimensionToCheck && Boolean(size) && size === sizeKey(row.proposedDimension);
}

function toCheck(row: DraftRow) {
  return quantityInDoubt(row) || dimensionInDoubt(row);
}

function complete(row: DraftRow) {
  return Boolean(row.line.product_type?.trim()) && Boolean(row.quantity.trim()) && validReviewQuantity(row);
}

/** On a saved card, the last correction asked and refused: the request saved does not hold it. */
const CORRECTION_NOT_SAVED = "La dernière correction demandée n'a pas été appliquée : la demande enregistrée ne la contient pas. Pour la faire, ouvrez la demande.";

/** Why « Enregistrer le brouillon » waits, in words, or nothing. */
function blockedBy(rows: DraftRow[]) {
  if (!rows.length) return "Ajoutez au moins une ligne.";
  const reasons = [
    rows.filter(toCheck).length ? plural(rows.filter(toCheck).length, "ligne à vérifier", "lignes à vérifier") : "",
    rows.filter((row) => !complete(row)).length ? plural(rows.filter((row) => !complete(row)).length, "ligne incomplète", "lignes incomplètes") : "",
  ].filter(Boolean);
  return reasons.length ? `Avant d'enregistrer : ${reasons.join(", ")}.` : null;
}

/**
 * The draft of a dictated material request (TI-744), in the chatbox: the request's fields, one line per article with
 * the review gestures of TI-740, and the one confirmation that saves the request and all its lines. A figure not found
 * in what was said waits for the member's check. Kept in memory with its page; never sent back to the model.
 */
export default function AssistantMaterialDraft({ owner, workflow, notice, onClose, onSaved, memory }: {
  owner: AssistantWorkflowOwner; workflow: MaterialDraft; notice?: string; onClose(): void; onSaved?(): void;
  memory?: MaterialDraftMemory;
}) {
  const fieldId = useId();
  const { projectId, draft } = workflow;
  const receiptKey = materialReceiptKey(owner, projectId);
  // Drawn again, the card holds the confirmation it had, even once the tab's copy went with a save that succeeded.
  // Drawn first, it starts as the page would apply a correction to it: from the save waiting in the tab, if any.
  const [kept] = useState(() => (memory?.read() as Kept | undefined) ?? initialKeptDraft(workflow, rememberedAttempt(receiptKey, projectId)));
  const [attempt, setAttempt] = useState(kept.attempt ?? undefined);
  const [recoveryStep, setRecoveryStep] = useState(kept.recoveryStep);
  const [form, setForm] = useState(kept.form);
  const [current, setCurrent] = useState(kept.current);
  const [saved, setSaved] = useState(kept.saved);
  const nextId = useRef(kept.nextId);
  const focusAfter = useRef<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [error, setError] = useState(kept.error);
  // The corrections said or written to the chatbox (TI-744), applied by the page to what this card keeps.
  const [correction, setCorrection] = useState<DraftCorrection | undefined>(kept.correction);
  const corrections = useRef(kept.corrections ?? 0);
  // Each card reads the technicians when it opens: never the list of an earlier card, which may miss the one prefilled.
  const [reading] = useState(() => crypto.randomUUID());
  const { data: options, error: optionsError, mutate } = useSWR(
    ["assistant-material-technicians", owner.userId, owner.tenantId, projectId, reading],
    async () => {
      const result = await loadAssistantMaterialTechnicians(owner, projectId);
      if (!result.ok) throw new Error(result.message);
      return result.data;
    },
    { shouldRetryOnError: false },
  );

  // A gesture that removes the focused control moves the focus to the next logical one, once it is drawn.
  useEffect(() => {
    memory?.write({
      form, current, saved, recoveryStep, nextId: nextId.current, attempt: attempt ?? null, error, corrections: corrections.current, correction,
    });
    if (!focusAfter.current) return;
    card.current?.querySelector<HTMLElement>(focusAfter.current)?.focus();
    focusAfter.current = null;
  });
  // How a save sent from an earlier drawing of this card ended, and a correction the page applied (or refused).
  useEffect(() => memory?.subscribe?.(() => {
    const ended = memory.read() as Kept;
    setSaved(ended.saved);
    setAttempt(ended.attempt ?? undefined);
    setRecoveryStep(ended.recoveryStep);
    setError(ended.error);
    if ((ended.corrections ?? 0) === corrections.current) return;
    corrections.current = ended.corrections ?? 0;
    setCorrection(ended.correction);
    if (!ended.correction?.applied) return;
    // The line the member is editing is never aimed at; a removed line that held the focus hands it to the next one.
    setForm((previous) => {
      const focused = document.activeElement?.closest<HTMLElement>("[data-row-summary]")?.dataset.rowSummary;
      const at = previous.rows.findIndex(({ id }) => String(id) === focused);
      if (at !== -1 && !ended.form.rows.some(({ id }) => String(id) === focused)) {
        const next = previous.rows.slice(at + 1).find(({ id }) => ended.form.rows.some((row) => row.id === id))
          ?? previous.rows.slice(0, at).reverse().find(({ id }) => ended.form.rows.some((row) => row.id === id));
        focusAfter.current = next ? `[data-row-summary="${next.id}"]` : "[data-add-line]";
      }
      return ended.form;
    });
    nextId.current = ended.nextId;
  }), [memory]);
  // Drawn in the conversation, the card brings its top into view there, without scrolling the page.
  useEffect(() => {
    const element = card.current;
    let log = element?.parentElement;
    while (log && !["auto", "scroll"].includes(getComputedStyle(log).overflowY)) log = log.parentElement;
    if (element && log) log.scrollTop += element.getBoundingClientRect().top - log.getBoundingClientRect().top;
  }, []);

  function setRows(rows: DraftRow[]) {
    setForm((previous) => ({ ...previous, rows }));
  }

  function updateRow(id: number, row: DraftRow) {
    setRows(form.rows.map((entry) => entry.id === id ? row : entry));
  }

  function removeRow(index: number) {
    const rows = form.rows.filter((_, position) => position !== index);
    const next = rows[index] ?? rows[index - 1];
    setRows(rows);
    setCurrent(null);
    focusAfter.current = next ? `[data-row-summary="${next.id}"]` : "[data-add-line]";
  }

  function addRow() {
    const id = nextId.current++;
    setRows([...form.rows, { id, quantity: "", proposed: "", proposedDimension: "", dimensionToCheck: false, line: {} }]);
    setCurrent(id);
    focusAfter.current = `[data-row-fields="${id}"] input`;
  }

  /** Records how a save ended, for this drawing and for any later one. */
  function settle(outcome: Outcome) {
    if (memory?.settle) memory.settle(outcome);
    if ("saved" in outcome) setSaved(outcome.saved ?? null);
    if ("attempt" in outcome) setAttempt(outcome.attempt ?? undefined);
    if (outcome.recoveryStep) setRecoveryStep(outcome.recoveryStep);
    if ("error" in outcome) setError(outcome.error);
  }

  function showSaved(confirmed: MaterialAttempt) {
    // Recorded with the card first: only then may the tab's copy of the confirmation go.
    settle({ saved: confirmed.id, attempt: confirmed, error: undefined });
    forgetAttempt(receiptKey, confirmed);
    announceMaterialRequestsChanged(projectId);
    onSaved?.();
    focusAfter.current = "[data-saved-link]";
  }

  async function findSaved() {
    if (!attempt || inFlight.current) return;
    inFlight.current = true;
    setDiscovering(true);
    setRecoveryStep("pending");
    setError(undefined);
    try {
      const response = await fetch(`/api/affaires/${projectId}/material-requests/${attempt.id}`, { cache: "no-store" });
      if (response.status === 404) {
        settle({ recoveryStep: "missing", error: "Cette demande est introuvable. Vous pouvez réessayer ou corriger les informations." });
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result?.data?.request?.id !== attempt.id) throw new Error();
      showSaved(attempt);
    } catch {
      settle({ error: "La demande précédente n'a pas pu être vérifiée." });
    } finally {
      inFlight.current = false;
      setDiscovering(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    let confirmed = attempt;
    if (!confirmed || recoveryStep === "editing") {
      const parsed = assistantMaterialSubmitSchema.safeParse({
        id: attempt?.id ?? crypto.randomUUID(), projectId, technicianId: form.technicianId || null,
        neededOn: form.neededOn || null, urgent: form.urgent,
        lines: form.rows.map(({ line, quantity }) => ({
          productType: line.product_type ?? "", quantity: quantityInput(quantity),
          unit: line.unit?.trim() || null, dimension: line.dimension?.trim() || null,
        })),
      });
      if (!parsed.success || blockedBy(form.rows)) {
        setError(blockedBy(form.rows) ?? "Indiquez pour chaque ligne un article et une quantité positive avec au plus trois décimales.");
        return;
      }
      confirmed = parsed.data;
    }
    if (!rememberAttempt(receiptKey, confirmed)) {
      setError("Le stockage de session est indisponible. Autorisez-le dans le navigateur pour pouvoir reprendre l'enregistrement en cas d'interruption.");
      return;
    }
    inFlight.current = true;
    setAttempt(confirmed);
    setRecoveryStep("pending");
    setSaving(true);
    setError(undefined);
    try {
      const result = await saveAssistantMaterialFromPage(owner, confirmed);
      if (!result.ok) {
        const refused = !attempt && !("unconfirmed" in result);
        settle({ error: result.message, ...(refused ? { attempt: null } : {}) });
        if (refused) forgetAttempt(receiptKey, confirmed);
        return;
      }
      if (result.data !== confirmed.id) throw new Error();
      showSaved(confirmed);
    } catch {
      settle({ error: SAVE_UNCONFIRMED });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const busy = saving || discovering;
  const recovery = Boolean(attempt) && recoveryStep !== "editing";
  const editable = !busy && !recovery;
  const technicianKnown = !form.technicianId || options?.technicians.some(({ id }) => id === form.technicianId);
  const blocked = recovery ? null : blockedBy(form.rows) ?? (technicianKnown ? null : "Sélectionnez un technicien disponible.");
  const spokenTechnician = !attempt && draft.technicianName && !draft.technicianId ? draft.technicianName : null;
  const reasonId = fieldId + "-blocked";
  const meta = options ? `Affaire « ${options.projectName} »` : undefined;

  if (saved) {
    return (
      <div ref={card} className={COMPOSER_CONTROLS}>
        <AssistantCard label="Demande de matériel enregistrée" title="Demande de matériel - enregistrée" meta={meta}
          footer={<>
            <AssistantCardLink tone="outline" data-saved-link href={materialRequestHref(projectId, saved)}>Ouvrir la demande</AssistantCardLink>
            <AssistantCardButton tone="quiet" type="button" onClick={onClose}>Fermer</AssistantCardButton>
          </>}>
          <p role="status" className="m-0">
            {form.rows.length === 1 ? "La demande et sa ligne sont enregistrées" : `La demande et ses ${form.rows.length} lignes sont enregistrées`} en brouillon.
          </p>
          {/* A refusal said before the save ended no longer holds: its gestures are gone. What holds is that the request saved
              lacks the correction last asked. */}
          <div aria-live="polite" aria-atomic="true" data-correction-report>
            {correction && !correction.applied ? <p className="text-(--workbook-composer-muted)">{CORRECTION_NOT_SAVED}</p> : null}
          </div>
        </AssistantCard>
      </div>
    );
  }

  return (
    <div ref={card} className={COMPOSER_CONTROLS}>
      {/* Only « Enregistrer le brouillon » saves: Enter in a field submits nothing, as in the fields of the lines. */}
      <form onSubmit={submit} aria-label="Brouillon de demande de matériel" onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) event.preventDefault();
      }}>
        <AssistantCard label="Demande de matériel - brouillon" title="Demande de matériel - brouillon"
          meta={meta} position={plural(form.rows.length, "ligne", "lignes")}
          footer={<>
            <AssistantCardButton tone="ink" type="submit" disabled={busy || Boolean(blocked)} aria-describedby={blocked ? reasonId : undefined}>
              {saving ? "Enregistrement…" : recovery ? "Réessayer l'enregistrement" : "Enregistrer le brouillon"}
            </AssistantCardButton>
            {/* An earlier save waiting is ended by its own gestures (find, send again, abandon): never left unresolved. */}
            {recovery ? null : (
              <AssistantCardButton tone="outline" type="button" disabled={busy} onClick={() => {
                if (attempt) forgetAttempt(receiptKey, attempt);
                onClose();
              }}>Abandonner</AssistantCardButton>
            )}
          </>}>
          <div className="space-y-2">
            {notice ? <p role="status" className="text-(--workbook-composer-muted)">{notice}</p> : null}
            {/* What the last correction changed, or why it changed nothing, read out when it arrives. */}
            <div aria-live="polite" aria-atomic="true" data-correction-report>
              {correction ? <p className={cn(!correction.applied && "text-(--workbook-composer-muted)")}>{correction.message}</p> : null}
            </div>
            {recovery && !saving ? (
              <div className="space-y-2 rounded-control border border-(--workbook-composer-border) p-2">
                <p className="m-0">Retrouvez la demande précédente ou réessayez avec les informations confirmées.</p>
                <div className="flex flex-wrap gap-2">
                  <AssistantCardButton tone="outline" type="button" disabled={busy} onClick={() => void findSaved()}>
                    {discovering ? "Vérification…" : "Retrouver la demande"}
                  </AssistantCardButton>
                  {recoveryStep === "missing" ? (
                    <AssistantCardButton tone="quiet" type="button" disabled={busy} onClick={() => {
                      setRecoveryStep("editing");
                      setError(undefined);
                    }}>Corriger le brouillon</AssistantCardButton>
                  ) : null}
                  {attempt ? (
                    <AssistantCardButton tone="quiet" type="button" disabled={busy} onClick={() => {
                      forgetAttempt(receiptKey, attempt);
                      onClose();
                    }}>Abandonner l&apos;enregistrement</AssistantCardButton>
                  ) : null}
                </div>
                <AssistantCardNote>
                  Abandonné, l&apos;enregistrement n&apos;est plus repris ici ; une demande déjà enregistrée reste dans les demandes de matériel.
                </AssistantCardNote>
              </div>
            ) : null}
            {optionsError ? (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="m-0">{userErrorMessage(optionsError, "Impossible de charger les techniciens.")}</p>
                <AssistantCardButton tone="quiet" type="button" onClick={() => { void mutate().catch(() => {}); }}>Réessayer</AssistantCardButton>
              </div>
            ) : null}
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
              <label className="grid gap-1 text-xs text-(--workbook-composer-muted)">
                Technicien
                <NativeSelect size="sm" className={selectControl} value={form.technicianId} disabled={!editable || !options}
                  onChange={(event) => setForm({ ...form, technicianId: event.target.value })}>
                  <option value="">{options ? "Aucun technicien" : "Chargement des techniciens…"}</option>
                  {options?.technicians.map((technician) => <option key={technician.id} value={technician.id}>{technician.name}</option>)}
                </NativeSelect>
              </label>
              <label className="grid gap-1 text-xs text-(--workbook-composer-muted)">
                Nécessaire le
                <Input size="sm" type="date" className={control} disabled={!editable} value={form.neededOn}
                  onChange={(event) => setForm({ ...form, neededOn: event.target.value })} />
              </label>
              <label className="grid gap-1 text-xs text-(--workbook-composer-muted)">
                Urgent
                <NativeSelect size="sm" className={selectControl} disabled={!editable} value={form.urgent ? "oui" : "non"}
                  onChange={(event) => setForm({ ...form, urgent: event.target.value === "oui" })}>
                  <option value="non">non</option>
                  <option value="oui">oui</option>
                </NativeSelect>
              </label>
            </div>
            {spokenTechnician ? (
              <AssistantCardNote>
                « {spokenTechnician} » ne désigne pas un seul technicien actif : choisissez-le dans la liste.
              </AssistantCardNote>
            ) : null}
            <div className="tabular-nums">
              <div aria-hidden="true" className={cn(columns, "pb-1 text-xs font-medium text-(--workbook-composer-muted)")}>
                <span>Article</span><span className="@max-[28rem]:hidden">Dimension</span><span className="text-end">Qté</span><span>U</span>
              </div>
              <ol aria-label="Lignes de la demande" className="max-h-[min(26dvh,14rem)] overflow-y-auto overscroll-contain">
                {form.rows.map((row, index) => {
                  const name = `Ligne ${index + 1}`;
                  const open = current === row.id;
                  const check = toCheck(row);
                  // The value replaced: the proposed one the member typed over, or the one a dictated correction replaced.
                  const struck = row.proposed && row.quantity.trim() !== row.proposed ? row.proposed
                    : row.was && row.quantity.trim() === row.proposed ? row.was : null;
                  const marked = correction?.added.includes(row.id) ? "ajoutée" : correction?.modified.includes(row.id) ? "modifiée" : null;
                  return (
                    <li key={row.id} className="border-t border-(--workbook-composer-border)">
                      <button type="button" data-row-summary={row.id} aria-expanded={open} disabled={recovery}
                        aria-label={`${name} : ${row.line.product_type || "article à préciser"}${check ? ", à vérifier" : ""}${marked ? `, ${marked}` : ""}`}
                        onClick={() => setCurrent(open ? null : row.id)}
                        className={cn(columns, "w-full rounded-tag py-1 text-start outline-none hover:bg-(--workbook-composer-control) focus-visible:outline-2 focus-visible:outline-ring")}>
                        <span className="min-w-0 break-words">
                          {row.line.product_type || "Article à préciser"}
                          {check ? <span className="ms-2 text-xs"><AssistantCardState kind="proposed">À vérifier</AssistantCardState></span> : null}
                          {marked ? <span className="ms-2 text-xs text-(--workbook-composer-muted)">{marked === "ajoutée" ? "Ajoutée" : "Modifiée"}</span> : null}
                        </span>
                        <span className="min-w-0 break-words @max-[28rem]:hidden">{row.line.dimension}</span>
                        <span className="typo-data whitespace-nowrap text-end">
                          {struck ? <s className="me-2 text-(--workbook-composer-muted)">{struck}</s> : null}
                          <span className={cn(struck && "rounded-tag bg-(--workbook-composer-accent-soft) px-2")}>{row.quantity || "-"}</span>
                        </span>
                        <span className="min-w-0 break-words">{row.line.unit}</span>
                      </button>
                      {open ? (
                        <div data-row-fields={row.id} className="space-y-2 pb-2 pt-1">
                          {quantityInDoubt(row) ? (
                            <p>La quantité « {row.proposed} » ne se retrouve pas, en chiffres, dans la demande reçue.</p>
                          ) : null}
                          {dimensionInDoubt(row) ? (
                            <p>La dimension proposée ne se retrouve pas telle quelle dans la demande reçue.</p>
                          ) : null}
                          {!row.proposed && !row.quantity ? <p>Aucune quantité n&apos;a été comprise : saisissez-la.</p> : null}
                          <MaterialLineReviewFields row={row} name={name} fields={FIELDS} disabled={!editable}
                            onChange={(next) => updateRow(row.id, { ...row, ...next })}
                            verify={[
                              ...(quantityInDoubt(row) ? [{ label: "Marquer la quantité vérifiée", onVerify: () => {
                                updateRow(row.id, { ...row, line: { ...row.line, quantity_doubtful: undefined } });
                                focusAfter.current = `[data-row-summary="${row.id}"]`;
                              } }] : []),
                              ...(dimensionInDoubt(row) ? [{ label: "Marquer la dimension vérifiée", onVerify: () => {
                                updateRow(row.id, { ...row, dimensionToCheck: false });
                                focusAfter.current = `[data-row-summary="${row.id}"]`;
                              } }] : []),
                            ]}>
                            <AssistantCardButton tone="quiet" type="button" onClick={() => removeRow(index)}>Retirer la ligne</AssistantCardButton>
                          </MaterialLineReviewFields>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </div>
            {editable ? (
              <AssistantCardNote>
                Dites « la deuxième, c&apos;est 8 » pour corriger, « ajoute… » pour une ligne de plus.
              </AssistantCardNote>
            ) : null}
            <AssistantCardButton tone="quiet" type="button" data-add-line disabled={!editable || form.rows.length >= ASSISTANT_MATERIAL_DRAFT_MAX_LINES} onClick={addRow}>
              Ajouter une ligne
            </AssistantCardButton>
            {blocked ? <AssistantCardNote id={reasonId}>{blocked}</AssistantCardNote> : null}
            {error ? <AssistantCardNote tone="plain" role="alert">{error}</AssistantCardNote> : null}
          </div>
        </AssistantCard>
      </form>
    </div>
  );
}
