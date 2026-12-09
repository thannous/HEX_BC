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
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { cn } from "@/lib/utils";

/** Quick-fill units shown beside the unit field so operators can tap common units on tablet as well as desktop. */
const QUICK_UNITS = ["m", "m²", "u", "ml", "Ft"] as const;

type ItemListSection = { itemId: string; label: string };

type ItemListSnapshotItem = {
  id: string;
  label: string;
  sections?: Array<{ id: string; title: string }>;
  origin?: { kind?: string; intentId?: string | null };
};

type ItemListSnapshot = {
  canWrite: boolean;
  current: {
    revision: number;
    items: ItemListSnapshotItem[];
  } | null;
};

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

async function fetchItemListSnapshot(projectId: string, signal?: AbortSignal): Promise<ItemListSnapshot> {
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
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded?: (added: AddedManualPoste) => void;
  onOpenPoste?: (itemId: string) => void;
}) {
  const { mutate } = useSWRConfig();
  const titleId = useId();
  const labelId = useId();
  const unitId = useId();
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
  const [unit, setUnit] = useState("");
  const [section, setSection] = useState("");
  const [basis, setBasis] = useState("");
  const [network, setNetwork] = useState("");
  const [material, setMaterial] = useState("");
  const [diameter, setDiameter] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const resetForm = useCallback(() => {
    setLabel("");
    setUnit("");
    setSection("");
    setBasis("");
    setNetwork("");
    setMaterial("");
    setDiameter("");
    setSubmitError(null);
    intent.current = crypto.randomUUID();
  }, []);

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

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitPoste(false);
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
                La liste des postes de cette affaire n’est pas encore initialisée.
              </Alert>
              <div>
                <Button variant="outline" size="sm" render={<Link href={`/dashboard/affaires/${projectId}/takeoff`} />} onClick={() => onOpenChange(false)}>
                  Ouvrir les métrés de l’affaire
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
                  onChange={(event) => setUnit(event.target.value)}
                  maxLength={16}
                  placeholder="ex. m, m², u, Ft"
                />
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
                        onClick={() => setUnit(quick)}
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

              {submitError ? <Alert variant="danger">{submitError}</Alert> : null}
            </DialogBody>

            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
                Annuler
              </Button>
              {onOpenPoste ? (
                <Button type="button" variant="outline" disabled={pending} onClick={() => void submitPoste(true)}>
                  {pending ? "Ajout en cours…" : "Ajouter et ouvrir le poste"}
                </Button>
              ) : null}
              <Button type="submit" disabled={pending}>
                {pending ? "Ajout en cours…" : "Ajouter au métré"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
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
      <Button
        type="button"
        variant={variant}
        size={size}
        className={cn("shrink-0 whitespace-nowrap pointer-coarse:min-h-11 pointer-coarse:px-4", className)}
        aria-label={compact ? "Nouveau poste : ajouter un poste manuel" : undefined}
        title={compact ? "Nouveau poste : ajouter un poste manuel" : undefined}
        onClick={() => setOpen(true)}
      >
        <Plus className="size-4" aria-hidden="true" />
        <span className={compact ? "max-2xl:sr-only" : undefined}>{compact ? "Nouveau poste" : "Ajouter un poste manuel"}</span>
      </Button>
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
