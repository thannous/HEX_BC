"use client";

import { ListPlus } from "lucide-react";
import { createContext, useCallback, useContext, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { fetchUnlistedFinds } from "@/lib/takeoff/item-table-client";
import { MANUAL_POSTE_LABEL_MAX, MANUAL_POSTE_UNITS, type ManualPosteUnit } from "@/lib/takeoff/manual-poste-contracts";
import { createManualPoste, MANUAL_POSTE_UNANSWERED } from "@/lib/takeoff/manual-poste-client";

/**
 * « Nouveau poste » from the plan, in « Repères du poste »: an article the analysed list does not name is added to the
 * affaire's list and counted on the plan of the analysis shown, in one command. The form asks only what the poste is
 * (Désignation), how it is counted (a unit of pieces, « u » by default) and, if the member wants, the section of the
 * list it joins; « Créer et pointer » creates it, then the detail shows it and arms the pointing, so that the next touch
 * on the plan places its first mark. Its quantity is then its retained marks', reviewed as any counted poste.
 */

export type NewPosteOnPlan = {
  projectId: string;
  /** Whose screen it is: the list's sections are read once per member and affaire (the ouvrages repérés' read). */
  viewerKey: string;
  /** The analysis (job) whose plan is shown: where the poste is counted. */
  jobId: string;
  /** The poste and its manual answer were created (or the same tap replayed): the detail shows it and arms the pointing. */
  onCreated: (created: { itemId: string; answerId: string }) => void;
};

const NewPosteOnPlanContext = createContext<NewPosteOnPlan | null>(null);

/** Offers « Nouveau poste » to the marks' tools where the screen knows the analysis shown; none elsewhere. */
export function NewPosteOnPlanProvider({ value, children }: { value: NewPosteOnPlan | null; children: ReactNode }) {
  return <NewPosteOnPlanContext.Provider value={value}>{children}</NewPosteOnPlanContext.Provider>;
}

export function useNewPosteOnPlan() {
  return useContext(NewPosteOnPlanContext);
}

/**
 * The pointing a poste just created waits for (CountMarksScope's `armAddFor`): its answer, while the detail shows that
 * poste. Another poste shown drops it: the member who went elsewhere before the pointing started never finds it armed
 * later on a poste they come back to.
 */
export function usePendingPointing(itemId: string) {
  const [pending, setPending] = useState<{ itemId: string; answerId: string } | null>(null);
  const [shown, setShown] = useState(itemId);
  if (shown !== itemId) {
    setShown(itemId);
    if (pending && pending.itemId.toLowerCase() !== itemId.toLowerCase()) setPending(null);
  }
  const clear = useCallback(() => setPending(null), []);
  return { armFor: pending && pending.itemId.toLowerCase() === itemId.toLowerCase() ? pending.answerId : null, arm: setPending, clear };
}

const UNIT_LABELS: Record<ManualPosteUnit, string> = { u: "u (unité)", pce: "pce (pièce)", ens: "ens (ensemble)", lot: "lot" };
const ADDED_SECTION = "postes ajoutes";

/** The button beside « Ajouter un repère »: it opens and closes the form, which it names. */
export function NewPosteButton({ open, onToggle, controls, disabled = false }: {
  open: boolean; onToggle: () => void; controls: string; disabled?: boolean;
}) {
  return (
    <Button size="md" variant={open ? "primary" : "outline"} aria-expanded={open} aria-controls={controls}
      className="h-11 flex-1 gap-2 px-4" disabled={disabled} onClick={onToggle}>
      <ListPlus aria-hidden="true" className="size-4" />Nouveau poste
    </Button>
  );
}

const sectionKey = (name: string) => name.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();

/**
 * The short form of « Nouveau poste ». What was typed stays after a refusal, and the same tap is sent again under the same
 * intention key: a lost answer never adds the poste twice. Échap closes it.
 */
export function NewPosteForm({ id, onClose }: { id: string; onClose: () => void }) {
  const context = useNewPosteOnPlan();
  const { mutate } = useSWRConfig();
  const fields = useId();
  const intent = useRef<string>(crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const { data: finds } = useSWR(context ? ["unlisted-finds", context.viewerKey, context.projectId] : null,
    () => fetchUnlistedFinds(context!.projectId), { shouldRetryOnError: false });
  if (!context) return null;
  const sections = (finds?.sections ?? []).filter(({ name }) => sectionKey(name) !== ADDED_SECTION);

  const submit = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    const label = String(data.get("label") ?? "").trim();
    if (!label) {
      setError("Donnez la désignation du poste.");
      form.querySelector<HTMLInputElement>("input[name=label]")?.focus();
      return;
    }
    setPending(true);
    setError(null);
    try {
      const created = await createManualPoste(context.projectId, { intent_key: intent.current, job_id: context.jobId, label,
        unit: String(data.get("unit") ?? "u") as ManualPosteUnit, section_of_item_id: String(data.get("section") ?? "") || null });
      intent.current = crypto.randomUUID();
      // The list changed: the table of items and the ouvrages repérés read it again.
      void mutate((key) => Array.isArray(key) && key[0] !== undefined && (key[0] === "item-table" || key[0] === "unlisted-finds")
        && key.includes(context.projectId));
      onClose();
      context.onCreated({ itemId: created.item_id, answerId: created.answer_id });
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : MANUAL_POSTE_UNANSWERED);
    } finally {
      setPending(false);
    }
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || pending) return;
    event.stopPropagation();
    onClose();
  };

  return (
    <form id={id} aria-label="Nouveau poste" className="flex flex-col gap-2" data-testid="reperes-nouveau-poste" noValidate
      onKeyDown={escape} onSubmit={(event) => { event.preventDefault(); void submit(event.currentTarget); }}>
      <p className="text-xs text-foreground-secondary">
        Un article absent de la liste : il rejoint la liste de l’affaire, ajouté par vous, et ses repères sur ce plan donnent sa quantité.
      </p>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${fields}-label`}>Désignation</Label>
        <Input id={`${fields}-label`} name="label" required maxLength={MANUAL_POSTE_LABEL_MAX} autoFocus autoComplete="off"
          className="pointer-coarse:h-11" aria-invalid={error === "Donnez la désignation du poste." || undefined} />
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="flex min-w-32 flex-1 flex-col gap-1">
          <Label htmlFor={`${fields}-unit`}>Unité</Label>
          <NativeSelect id={`${fields}-unit`} name="unit" defaultValue="u" className="pointer-coarse:h-11">
            {MANUAL_POSTE_UNITS.map((unit) => <option key={unit} value={unit}>{UNIT_LABELS[unit]}</option>)}
          </NativeSelect>
        </div>
        <div className="flex min-w-40 flex-[2_1_10rem] flex-col gap-1">
          <Label htmlFor={`${fields}-section`}>Section (facultative)</Label>
          <NativeSelect id={`${fields}-section`} name="section" defaultValue="" className="pointer-coarse:h-11">
            <option value="">Postes ajoutés</option>
            {sections.map(({ itemId, name }) => <option key={itemId} value={itemId}>{name}</option>)}
          </NativeSelect>
        </div>
      </div>
      {error ? <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="md" variant="ghost" className="h-11 px-4" disabled={pending} onClick={onClose}>Annuler</Button>
        <Button type="submit" size="md" variant="primary" className="h-11 px-4" loading={pending}>Créer et pointer</Button>
      </div>
    </form>
  );
}
