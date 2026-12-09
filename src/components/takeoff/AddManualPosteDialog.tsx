"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { useSWRConfig } from "swr";

import { postItemListCommand } from "@/components/takeoff/TakeoffItemListActions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { MANUAL_POSTE_UNITS } from "@/lib/takeoff/manual-poste-contracts";
import { createManualPoste, MANUAL_POSTE_UNANSWERED, readManualPosteAllowed } from "@/lib/takeoff/manual-poste-client";
import { proposeManualPosteUnit } from "@/lib/takeoff/poste-unit-proposal";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { cn } from "@/lib/utils";

/** Quick-fill units shown beside the unit field so operators can tap common units on tablet as well as desktop. */
const QUICK_UNITS = ["m", "m²", "u", "ml", "Ft"] as const;

type ItemListSection = { itemId: string; label: string };

export type ItemListSnapshotItem = {
  id: string;
  label: string;
  sections?: Array<{ id: string; title: string }>;
  origin?: { kind?: string; intentId?: string | null };
  expectedUnit?: string | null;
};

type ItemListSnapshot = {
  canWrite: boolean;
  current: {
    revision: number;
    items: ItemListSnapshotItem[];
  } | null;
};

/**
 * The plan the dialog is opened on (the poste detail): its analysis. Where the server says that analysis is the plan's
 * current one (public.read_takeoff_manual_poste_allowed), the primary action is « Créer et pointer »: the poste added to
 * the list and counted by hand in that analysis (its manual answer), then shown and its pointing armed. Elsewhere the
 * dialog adds to the list only and says why in one line.
 */
export type ManualPostePlan = {
  jobId: string;
  onCreated: (created: { itemId: string; answerId: string; label: string }) => void;
};

/** Said when the plan shown cannot take the poste now: it joins the list and is read with the next analysis. */
export const MANUAL_POSTE_LIST_ONLY_NOTE = "Ce plan n’a pas d’analyse publiée : le poste sera lu au prochain métré.";
/** Said when the unit typed is not a count: only a poste counted in pieces is pointed on the plan. */
export const MANUAL_POSTE_COUNT_UNIT_NOTE = `Seul un poste compté à la pièce (${MANUAL_POSTE_UNITS.join(", ")}) se pointe sur le plan : `
  + "avec une autre unité, il est ajouté à la liste seulement.";

/** Said under the unit while it is the one the poste's name proposes (proposeManualPosteUnit), until the member touches it. */
export const MANUAL_POSTE_UNIT_PROPOSED_NOTE = "Proposée d’après le nom";

export type AddedManualPoste = {
  itemId: string | null;
  label: string;
  revision: number;
  opened?: boolean;
  openFailed?: boolean;
};

function sectionOptionsOf(items: readonly ItemListSnapshotItem[]): ItemListSection[] {
  const seen = new Set<string>();
  const sections: ItemListSection[] = [];
  for (const item of items) {
    const path = (item.sections ?? []).map((entry) => entry.title).filter(Boolean).join(" / ");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    sections.push({ itemId: item.id, label: path });
  }
  return sections;
}

export async function fetchItemListSnapshot(projectId: string, signal?: AbortSignal): Promise<ItemListSnapshot> {
  const response = await fetch(`/api/affaires/${projectId}/takeoff/item-list`, {
    cache: "no-store",
    signal,
  });
  // The route answers in the API envelope (`ok()`, src/lib/http/api-response.ts): `{ ok: true, data }` or `{ ok: false, error }`.
  const payload = await response.json().catch(() => null) as { data?: ItemListSnapshot; error?: { message?: string } } | null;
  if (!response.ok) {
    throw new Error(payload?.error?.message ?? "La liste des postes n’a pas pu être chargée.");
  }
  const snapshot = payload?.data;
  if (!snapshot || typeof snapshot.canWrite !== "boolean") {
    throw new Error("Réponse inattendue lors du chargement de la liste des postes.");
  }
  return snapshot;
}

function findCreatedItemId(items: readonly ItemListSnapshotItem[], sentIntent: string, label: string): string | null {
  const intent = sentIntent.toLowerCase();
  const byIntent = items.find((item) => item.origin?.kind === "manual" && item.origin.intentId?.toLowerCase() === intent);
  if (byIntent) return byIntent.id;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.origin?.kind === "manual" && item.label.trim() === label) {
      return item.id;
    }
  }
  return null;
}

export function AddManualPosteDialog({
  projectId,
  open,
  onOpenChange,
  onAdded,
  onOpenPoste,
  plan = null,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded?: (added: AddedManualPoste) => void;
  onOpenPoste?: (itemId: string) => void;
  /** Opened on a plan's analysis (the poste detail): « Créer et pointer » where that analysis takes the poste. */
  plan?: ManualPostePlan | null;
}) {
  const { mutate } = useSWRConfig();
  const titleId = useId();
  const labelId = useId();
  const unitId = useId();
  const unitNoteId = useId();
  const sectionId = useId();
  const basisId = useId();
  const networkId = useId();
  const materialId = useId();
  const diameterId = useId();
  const labelRef = useRef<HTMLInputElement>(null);
  const intent = useRef<string>(crypto.randomUUID());

  const [snapshot, setSnapshot] = useState<ItemListSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [label, setLabel] = useState("");
  // The unit the member typed or chose; until then (`unitTouched` false) it is the form's default (empty, « u » on a
  // plan), and the unit the poste's name proposes takes its place, on a plan too: a length named so (« Tuyauterie PVC EU
  // Ø125 ») is not counted, and the note says it is added to the list only. Focusing the field chooses nothing; a unit
  // the member typed or picked is never replaced.
  const [unitValue, setUnitValue] = useState("");
  const [unitTouched, setUnitTouched] = useState(false);
  const [section, setSection] = useState("");
  const [basis, setBasis] = useState("");
  const [network, setNetwork] = useState("");
  const [material, setMaterial] = useState("");
  const [diameter, setDiameter] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Whether the plan's analysis takes the poste (« Créer et pointer »): null while it is read, or without a plan.
  const [planAllowed, setPlanAllowed] = useState<boolean | null>(null);
  const planJob = plan?.jobId ?? null;

  const resetForm = useCallback(() => {
    setLabel("");
    // On a plan, a poste is pointed by default: counted in units.
    setUnitValue(planJob ? "u" : "");
    setUnitTouched(false);
    setSection("");
    setBasis("");
    setNetwork("");
    setMaterial("");
    setDiameter("");
    setSubmitError(null);
    intent.current = crypto.randomUUID();
  }, [planJob]);

  const loadList = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await fetchItemListSnapshot(projectId, signal);
      if (signal?.aborted) return;
      setSnapshot(next);
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      setSnapshot(null);
      setLoadError(error instanceof Error ? error.message : "La liste des postes n’a pas pu être chargée.");
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    resetForm();
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [loadList, open, resetForm]);

  // The plan's analysis, asked each time the dialog opens: a refused or failed read adds to the list only.
  useEffect(() => {
    setPlanAllowed(null);
    if (!open || !planJob) return;
    let current = true;
    readManualPosteAllowed(projectId, planJob).then(({ allowed }) => { if (current) setPlanAllowed(allowed); },
      () => { if (current) setPlanAllowed(false); });
    return () => { current = false; };
  }, [open, planJob, projectId]);
  const pointing = Boolean(plan && planAllowed);
  const proposedUnit = unitTouched ? null : proposeManualPosteUnit(label);
  const unit = proposedUnit ?? unitValue;
  const chooseUnit = (next: string) => {
    setUnitValue(next);
    setUnitTouched(true);
  };
  const countedUnit = isTakeoffCountUnit(unit.trim());

  const canFormRender = Boolean(!loading && !loadError && snapshot?.canWrite && snapshot.current);
  useEffect(() => {
    if (!open || !canFormRender) return;
    labelRef.current?.focus();
  }, [canFormRender, open]);

  const submitPoste = async (openAfter: boolean) => {
    if (!snapshot?.canWrite || !snapshot.current || pending) return;
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setSubmitError("La désignation du poste est obligatoire.");
      labelRef.current?.focus();
      return;
    }

    setPending(true);
    setSubmitError(null);

    const sentIntent = intent.current;
    const baseRevision = snapshot.current.revision;
    const qualifiers = Object.fromEntries(
      ([
        ["network", network.trim()],
        ["material", material.trim()],
        ["diameter", diameter.trim()],
      ] as const).filter(([, value]) => value.length > 0),
    );

    const failure = await postItemListCommand(
      `/api/affaires/${projectId}/takeoff/item-list/items`,
      {
        expected_revision: baseRevision,
        intent_key: sentIntent,
        label: trimmedLabel,
        expected_unit: unit.trim() || null,
        measurement_basis: basis.trim() || null,
        qualifiers,
        section_of_item_id: section || null,
      },
      "Impossible de joindre le serveur pour ajouter le poste. Réessayez : il ne sera pas créé deux fois.",
    );

    if (failure) {
      if (failure.kind === "refused" && failure.status >= 400 && failure.status < 500) {
        intent.current = crypto.randomUUID();
        if (failure.status === 409) {
          try {
            const refreshed = await fetchItemListSnapshot(projectId);
            setSnapshot(refreshed);
            if (section && (!refreshed.current || !sectionOptionsOf(refreshed.current.items).some((entry) => entry.itemId === section))) {
              setSection("");
            }
          } catch {
            // Keep prior snapshot error context secondary to the 409 refusal message.
          }
        }
      }
      setPending(false);
      setSubmitError(failure.message);
      return;
    }

    intent.current = crypto.randomUUID();

    let createdId: string | null = null;
    let nextRevision = baseRevision + 1;
    try {
      const latest = await fetchItemListSnapshot(projectId);
      if (latest.current) {
        nextRevision = latest.current.revision;
        createdId = findCreatedItemId(latest.current.items, sentIntent, trimmedLabel);
      }
    } catch {
      // The item has been saved even if reading the updated list fails.
    }

    await mutate(
      (key) => Array.isArray(key)
        && ((key[2] === projectId && (key[0] === "item-table" || key[0] === "unlisted-finds"))
          || (key[0] === "affaire-quantity-review" && key[1] === projectId)),
    ).catch(() => undefined);

    const opened = Boolean(openAfter && createdId && onOpenPoste);
    const openFailed = Boolean(openAfter && onOpenPoste && !createdId);
    setPending(false);
    resetForm();
    onOpenChange(false);
    onAdded?.({ itemId: createdId, label: trimmedLabel, revision: nextRevision, opened, openFailed });
    if (opened && createdId && onOpenPoste) {
      onOpenPoste(createdId);
    }
  };

  /** « Créer et pointer »: the poste and its manual answer in the plan's analysis, then shown with its pointing armed. */
  const submitPointed = async () => {
    if (!plan || !snapshot?.canWrite || !snapshot.current || pending) return;
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setSubmitError("La désignation du poste est obligatoire.");
      labelRef.current?.focus();
      return;
    }
    setPending(true);
    setSubmitError(null);
    const qualifiers = Object.fromEntries(([["network", network.trim()], ["material", material.trim()],
      ["diameter", diameter.trim()]] as const).filter(([, value]) => value.length > 0));
    try {
      const created = await createManualPoste(projectId, { intent_key: intent.current, job_id: plan.jobId, label: trimmedLabel,
        unit: unit.trim(), measurement_basis: basis.trim() || null, qualifiers, section_of_item_id: section || null });
      await mutate(
        (key) => Array.isArray(key)
          && ((key[2] === projectId && (key[0] === "item-table" || key[0] === "unlisted-finds"))
            || (key[0] === "affaire-quantity-review" && key[1] === projectId)),
      ).catch(() => undefined);
      setPending(false);
      resetForm();
      onOpenChange(false);
      plan.onCreated({ itemId: created.item_id, answerId: created.answer_id, label: trimmedLabel });
    } catch (caught) {
      // A refusal is decided: the next tap is a new gesture. A lost answer keeps its key, never adding the poste twice.
      if (isTakeoffApiError(caught) && caught.status >= 400 && caught.status < 500) intent.current = crypto.randomUUID();
      // A conflict may say the plan no longer takes it (a later analysis, a plan sent): ask again, so that « Créer et
      // pointer » is offered only while it still holds.
      if (isTakeoffApiError(caught) && caught.status === 409) {
        setPlanAllowed(await readManualPosteAllowed(projectId, plan.jobId).then(({ allowed }) => allowed, () => false));
      }
      setPending(false);
      setSubmitError(caught instanceof Error && caught.message ? caught.message : MANUAL_POSTE_UNANSWERED);
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pointing && countedUnit) void submitPointed();
    else void submitPoste(false);
  };

  const sections = snapshot?.current ? sectionOptionsOf(snapshot.current.items) : [];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent size="lg" initialFocus={labelRef}>
        <DialogHeader>
          <DialogTitle id={titleId}>Ajouter un poste manuel au métré</DialogTitle>
          <DialogDescription>
            Ajoutez directement un poste à la liste du métré de l’affaire sans attendre une proposition automatique ou un DPGF.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <DialogBody className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Spinner />
            <span>Chargement de la liste des postes…</span>
          </DialogBody>
        ) : loadError ? (
          <>
            <DialogBody className="space-y-4">
              <Alert variant="danger">{loadError}</Alert>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Fermer</Button>
              <Button type="button" onClick={() => void loadList()}>Réessayer</Button>
            </DialogFooter>
          </>
        ) : snapshot && !snapshot.canWrite ? (
          <>
            <DialogBody>
              <Alert variant="info">Lecture seule : seul un opérateur du métré peut ajouter un poste.</Alert>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Fermer</Button>
            </DialogFooter>
          </>
        ) : snapshot && !snapshot.current ? (
          <>
            <DialogBody className="space-y-4">
              <Alert variant="warning">
                Cette affaire n’a pas encore de liste des postes. Enregistrez-la d’abord dans « Postes à mesurer », puis ajoutez votre poste.
              </Alert>
              <div>
                <Button variant="outline" size="sm" render={<Link href={`/dashboard/affaires/${projectId}/takeoff?postes=liste#postes-a-mesurer`} />} onClick={() => onOpenChange(false)}>
                  Ouvrir « Postes à mesurer »
                </Button>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Fermer</Button>
            </DialogFooter>
          </>
        ) : (
          <form aria-labelledby={titleId} onSubmit={handleFormSubmit} className="contents">
            <DialogBody className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={labelId}>Désignation du poste</Label>
                <Input
                  ref={labelRef}
                  id={labelId}
                  name="label"
                  value={label}
                  onChange={(event) => {
                    setLabel(event.target.value);
                    if (submitError) setSubmitError(null);
                  }}
                  maxLength={300}
                  required
                  placeholder="ex. Canalisation cuivre Ø 22 mm"
                  aria-invalid={submitError && !label.trim() ? true : undefined}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor={unitId}>Unité (vide : à préciser)</Label>
                <Input
                  id={unitId}
                  name="unit"
                  value={unit}
                  onChange={(event) => chooseUnit(event.target.value)}
                  maxLength={16}
                  placeholder="ex. m, m², u, Ft"
                  aria-describedby={proposedUnit ? unitNoteId : undefined}
                />
                {proposedUnit ? (
                  <p id={unitNoteId} className="text-xs text-muted-foreground" data-testid="poste-manuel-unite-proposee">
                    {MANUAL_POSTE_UNIT_PROPOSED_NOTE}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2 pt-1" role="group" aria-label="Unités rapides">
                  {QUICK_UNITS.map((quick) => {
                    const active = unit.trim() === quick;
                    return (
                      <Button
                        key={quick}
                        type="button"
                        size="xs"
                        variant={active ? "secondary" : "outline"}
                        className="pointer-coarse:min-h-11 pointer-coarse:px-4"
                        aria-pressed={active}
                        onClick={() => chooseUnit(quick)}
                      >
                        {quick}
                      </Button>
                    );
                  })}
                </div>
              </div>

              {sections.length > 0 ? (
                <div className="space-y-2">
                  <Label htmlFor={sectionId}>Section</Label>
                  <NativeSelect
                    id={sectionId}
                    name="section"
                    value={section}
                    onChange={(event) => setSection(event.target.value)}
                  >
                    <option value="">Postes ajoutés</option>
                    {sections.map((entry) => (
                      <option key={entry.itemId} value={entry.itemId}>{entry.label}</option>
                    ))}
                  </NativeSelect>
                </div>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor={basisId}>Base de mesure</Label>
                <Input
                  id={basisId}
                  name="basis"
                  value={basis}
                  onChange={(event) => setBasis(event.target.value)}
                  maxLength={300}
                  placeholder="ex. Au ml développé, à l’unité"
                />
              </div>

              <Disclosure label="Précisions techniques (optionnel)">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="space-y-2">
                    <Label htmlFor={networkId}>Réseau</Label>
                    <Input
                      id={networkId}
                      name="network"
                      value={network}
                      onChange={(event) => setNetwork(event.target.value)}
                      maxLength={120}
                      placeholder="ex. EF / ECS"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={materialId}>Matière</Label>
                    <Input
                      id={materialId}
                      name="material"
                      value={material}
                      onChange={(event) => setMaterial(event.target.value)}
                      maxLength={120}
                      placeholder="ex. Cuivre, PVC"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={diameterId}>Diamètre</Label>
                    <Input
                      id={diameterId}
                      name="diameter"
                      value={diameter}
                      onChange={(event) => setDiameter(event.target.value)}
                      maxLength={120}
                      placeholder="ex. DN 20"
                    />
                  </div>
                </div>
              </Disclosure>

              {plan && planAllowed === false ? (
                <p className="text-sm text-muted-foreground" data-testid="poste-manuel-liste-seule">{MANUAL_POSTE_LIST_ONLY_NOTE}</p>
              ) : null}
              {pointing && !countedUnit ? (
                <p className="text-sm text-muted-foreground" data-testid="poste-manuel-unite-comptee">{MANUAL_POSTE_COUNT_UNIT_NOTE}</p>
              ) : null}
              {submitError ? <Alert variant="danger">{submitError}</Alert> : null}
            </DialogBody>

            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
                Annuler
              </Button>
              {pointing ? (
                <>
                  <Button type="button" variant="outline" disabled={pending} onClick={() => void submitPoste(false)}>
                    Ajouter au métré
                  </Button>
                  <Button type="submit" disabled={pending || !countedUnit}>
                    {pending ? "Création en cours…" : "Créer et pointer"}
                  </Button>
                </>
              ) : (
                <>
                  {onOpenPoste ? (
                    <Button type="button" variant="outline" disabled={pending} onClick={() => void submitPoste(true)}>
                      {pending ? "Ajout en cours…" : "Ajouter et ouvrir le poste"}
                    </Button>
                  ) : null}
                  <Button type="submit" disabled={pending || (Boolean(plan) && planAllowed === null)}>
                    {pending ? "Ajout en cours…" : "Ajouter au métré"}
                  </Button>
                </>
              )}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The button that opens the dialog, apart from it: a screen with one dialog and several entry points renders its own. */
export function AddManualPosteTrigger({ compact = false, variant = "outline", size, className, onClick }: {
  compact?: boolean; variant?: ComponentProps<typeof Button>["variant"]; size?: ComponentProps<typeof Button>["size"];
  className?: string; onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className={cn("shrink-0 whitespace-nowrap pointer-coarse:min-h-11 pointer-coarse:px-4", className)}
      aria-label={compact ? "Nouveau poste : ajouter un poste manuel" : undefined}
      title={compact ? "Nouveau poste : ajouter un poste manuel" : undefined}
      onClick={onClick}
    >
      <Plus className="size-4" aria-hidden="true" />
      <span className={compact ? "max-2xl:sr-only" : undefined}>{compact ? "Nouveau poste" : "Ajouter un poste manuel"}</span>
    </Button>
  );
}

export type AddManualPosteButtonProps = {
  projectId: string;
  compact?: boolean;
  variant?: ComponentProps<typeof Button>["variant"];
  size?: ComponentProps<typeof Button>["size"];
  className?: string;
  onAdded?: (added: AddedManualPoste) => void;
  onOpenPoste?: (itemId: string) => void;
};

/**
 * Trigger button + modal dialog for adding a manual poste from client takeoff screens (no Next router dependency).
 */
export function AddManualPosteButton({
  projectId,
  compact = false,
  variant = "outline",
  size,
  className,
  onAdded,
  onOpenPoste,
}: AddManualPosteButtonProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <AddManualPosteTrigger compact={compact} variant={variant} size={size} className={className} onClick={() => setOpen(true)} />
      <AddManualPosteDialog
        projectId={projectId}
        open={open}
        onOpenChange={setOpen}
        onAdded={onAdded}
        onOpenPoste={onOpenPoste}
      />
    </>
  );
}

/**
 * Router-aware wrapper for Server Component / hub headers: refreshes server data after an add and navigates to the new
 * poste detail when « Ajouter et ouvrir le poste » is chosen.
 */
export function AffaireAddManualPosteButton({
  projectId,
  compact = false,
  variant = "outline",
  size,
  className,
}: Omit<AddManualPosteButtonProps, "onAdded" | "onOpenPoste">) {
  const router = useRouter();

  return (
    <AddManualPosteButton
      projectId={projectId}
      compact={compact}
      variant={variant}
      size={size}
      className={className}
      onAdded={() => router.refresh()}
      onOpenPoste={(itemId) => router.push(takeoffItemDetailHref({ projectId, itemId }))}
    />
  );
}
