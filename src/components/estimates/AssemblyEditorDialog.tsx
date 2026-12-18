"use client";

import { useEffect, useMemo, useState } from "react";
import { PlusIcon } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import type { CatalogueItem } from "@/components/catalogue/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { quantityAmountCents } from "@/lib/money";
import { ComponentKind, KitContents } from "./AssemblyKitContents";
import { reviewLabels } from "@/lib/estimates/assembly-review";
import { AssemblyComposition, AssemblyStrip, formatAssemblyAmount } from "./AssemblyComposition";
import { AssemblyCostRow } from "./AssemblyCostRow";
import { AssemblySupport } from "./AssemblySupport";
import { assemblyCostPreview } from "./assembly-cost-preview";
import style from "./assembly-composition.module.css";
import { cn } from "@/lib/utils";
import { AssemblyArticlesPicker, toCatalogueRecoveryQuery } from "@/components/estimates/AssemblyCatalogueSearch";
import {
  createEmptyItem,
  draftCost,
  isBlankItem,
  linkToArticle,
  MAX_ASSEMBLY_LINES,
  metadataRecord,
  readFiniteNumber,
  readLineQuantity,
  toArticleLine,
  toCountedLine,
  toDraftItems,
  toDraftMembers,
  toLinkedArticle,
  type AssemblyDraftItem,
  type AssemblyDraftMember,
  type AssemblyEditorArticle,
  type AssemblyEditorInput,
} from "@/components/estimates/assembly-editor-draft";
import { countLinesWithoutReferencePrice, withLineHoursPerUnit } from "@/lib/estimates/assembly-article-link";
import type {
  EstimateAssemblyDetail,
  EstimateAssemblyLaborRole,
  EstimateAssemblySummary,
  EstimateAssemblySupplyType,
} from "@/lib/estimates/assemblies-client";

export type { AssemblyEditorArticle, AssemblyEditorInput } from "@/components/estimates/assembly-editor-draft";

type AssemblyEditorDialogProps = {
  isSubmitting: boolean;
  initialValue?: EstimateAssemblyDetail | null;
  /** A new ouvrage starts with one line linked to each of these articles, at quantity 1 (« Créer un kit »). */
  initialArticles?: ReadonlyArray<AssemblyEditorArticle>;
  /** Why the caller could not save the ouvrage, shown in the editor that keeps its lines. */
  error?: string | null;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes: EstimateAssemblySupplyType[];
  availableAssemblies?: EstimateAssemblySummary[];
  onClose: () => void;
  onSubmit: (input: AssemblyEditorInput) => Promise<void> | void;
};

export function AssemblyEditorDialog({
  isSubmitting,
  initialValue,
  initialArticles,
  error = null,
  laborRoles,
  supplyTypes,
  availableAssemblies = [],
  onClose,
  onSubmit,
}: AssemblyEditorDialogProps) {
  const isEditMode = Boolean(initialValue);
  const [name, setName] = useState(() => initialValue?.name ?? "");
  const [description, setDescription] = useState(() => initialValue?.description ?? "");
  const [referenceCode, setReferenceCode] = useState(() => initialValue?.referenceCode ?? "");
  const [assemblyUnit, setAssemblyUnit] = useState(() => initialValue?.unit ?? "");
  const [items, setItems] = useState<AssemblyDraftItem[]>(() =>
    !initialValue && initialArticles && initialArticles.length > 0
      ? initialArticles.map((article, index) => toArticleLine(article, index + 1, { laborRoles, supplyTypes }))
      : toDraftItems(initialValue),
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selectedIndex = Math.max(
    0,
    items.findIndex((item) => item.key === selectedKey),
  );
  const [isArticlesPickerOpen, setIsArticlesPickerOpen] = useState(false);
  const [members, setMembers] = useState<AssemblyDraftMember[]>(() => toDraftMembers(initialValue));
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialValue) return;

    const initialItems = toDraftItems(initialValue);
    const candidates = initialItems
      .map((item) => ({ item }))
      .filter(
        ({ item }) =>
          item.costType !== "labor" &&
          !item.productId &&
          !metadataRecord(item.sourceMetadata).supply_reason &&
          readFiniteNumber(item.unitCostEuros, 0) === 0 &&
          item.title.trim().length >= 2,
      );
    if (candidates.length === 0) return;

    const abortController = new AbortController();
    let cancelled = false;

    void Promise.all(
      candidates.map(async ({ item }) => {
        const searchParams = new URLSearchParams({
          search: toCatalogueRecoveryQuery(item.title),
          limit: "8",
          validated_only: "true",
        });

        try {
          const payload = await fetchApi<{ items: CatalogueItem[] }>(`/api/catalogue?${searchParams.toString()}`, {
            signal: abortController.signal,
          });
          const exactMatch = (payload.items ?? []).find(
            (suggestion) =>
              suggestion.designation.trim().toLocaleLowerCase("fr") === item.title.trim().toLocaleLowerCase("fr"),
          );
          if (!exactMatch || typeof exactMatch.unit_price_cents !== "number" || exactMatch.unit_price_cents <= 0) {
            return null;
          }
          return { item, catalogueItem: exactMatch };
        } catch {
          return null;
        }
      }),
    ).then((recoveries) => {
      if (cancelled) return;
      setItems((previous) =>
        previous.map((item) => {
          const recovery = recoveries.find((entry) => entry?.item.key === item.key);
          if (
            !recovery ||
            item.costType === "labor" ||
            item.productId ||
            metadataRecord(item.sourceMetadata).supply_reason ||
            item.title.trim().toLocaleLowerCase("fr") !== recovery.item.title.trim().toLocaleLowerCase("fr") ||
            readFiniteNumber(item.unitCostEuros, 0) !== 0
          ) {
            return item;
          }
          // The exact designation names the article: the line is linked to it, its title and unit kept.
          return {
            ...item,
            ...linkToArticle(item, toLinkedArticle(recovery.catalogueItem)),
            title: item.title,
            unit: item.unit || recovery.catalogueItem.unit?.trim() || "",
          };
        }),
      );
    });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [initialValue]);

  const modalTitle = isEditMode ? "Modifier l'ouvrage" : "Nouvel ouvrage";
  const linesWithoutReferencePrice = countLinesWithoutReferencePrice(items.map(toCountedLine));
  const assemblyMetricsById = useMemo(() => {
    const metrics = new Map<string, { directCostCents: number; laborHours: number; incomplete: boolean }>();

    availableAssemblies.forEach((assembly) => {
      metrics.set(assembly.id, {
        directCostCents: assembly.directCostCents ?? 0,
        laborHours: assembly.averageTimeHours ?? 0,
        incomplete: assembly.directCostCents == null || (assembly.itemsWithoutReferencePrice ?? 0) > 0,
      });
    });
    (initialValue?.members ?? []).forEach((member) => {
      if (!member.child_assembly || metrics.has(member.child_assembly_id)) {
        return;
      }
      metrics.set(member.child_assembly_id, {
        directCostCents: member.child_assembly.ds_cents,
        laborHours: member.child_assembly.avg_time_hours ?? 0,
        incomplete: false,
      });
    });
    return metrics;
  }, [availableAssemblies, initialValue]);

  const costs = useMemo(
    () => assemblyCostPreview(items, laborRoles, supplyTypes),
    [items, laborRoles, supplyTypes],
  );
  const memberName = (id: string) => availableAssemblies.find(a => a.id === id)?.name ??
    initialValue?.members?.find(a => a.child_assembly_id === id)?.child_assembly?.name ?? "À choisir";
  const kits = members.map((member) => {
    const metrics = assemblyMetricsById.get(member.childAssemblyId);
    const quantity = readFiniteNumber(member.quantity, 0);
    return {
      ...member,
      title: memberName(member.childAssemblyId),
      cost: draftCost(() => quantityAmountCents(Math.max(quantity, 0), metrics?.directCostCents ?? 0)),
      incomplete: !metrics || metrics.incomplete || !member.quantity || quantity < 0,
    };
  });
  const membersCost = kits.reduce((total, kit) => total + kit.cost, 0);
  const directCostCents = costs.total + membersCost;
  const laborHours = useMemo(
    () =>
      items.reduce((total, item) => total + Math.max(readFiniteNumber(item.laborHours, 0), 0), 0) +
      members.reduce((total, member) => {
        const quantity = Math.max(readFiniteNumber(member.quantity, 0), 0);
        return total + quantity * (assemblyMetricsById.get(member.childAssemblyId)?.laborHours ?? 0);
      }, 0),
    [assemblyMetricsById, items, members],
  );

  function updateItem(index: number, patch: Partial<AssemblyDraftItem>) {
    setItems((previous) =>
      previous.map((item, itemIndex) => {
        if (itemIndex !== index) return item;
        const next = { ...item, ...patch };
        const metadata = { ...metadataRecord(next.sourceMetadata) };
        if (next.productId || Number(next.unitCostEuros) > 0 || next.costType === "labor") delete metadata.supply_reason;
        if (metadata.supply_reason) delete metadata.article_to_choose;
        if (Number(next.laborHours) > 0 || next.costType === "labor") delete metadata.labor_reason;
        if (next.productId !== item.productId && next.productId) delete metadata.labor_reason;
        return { ...next, sourceMetadata: metadata };
      }),
    );
  }

  function selectItem(index: number) {
    setSelectedKey(items[index].key);
    document.getElementById("assembly-item-" + index)?.scrollIntoView?.({ block: "nearest" });
  }

  function moveItem(offset: number) {
    const target = selectedIndex + offset;
    if (target < 0 || target >= items.length || isSubmitting) return;
    setSelectedKey(items[selectedIndex].key);
    setItems((previous) => {
      const next = [...previous];
      [next[selectedIndex], next[target]] = [next[target], next[selectedIndex]];
      return next;
    });
  }

  function addItem() {
    const next = createEmptyItem(items.length + 1);
    setSelectedKey(next.key);
    setItems((previous) => [...previous, next]);
    requestAnimationFrame(() =>
      document.getElementById("assembly-item-" + items.length + "-title-input")?.focus(),
    );
  }

  function addArticles(articles: ReadonlyArray<AssemblyEditorArticle>) {
    const kept = items.filter((item) => !isBlankItem(item));
    const added = articles.map((article, index) =>
      toArticleLine(article, kept.length + index + 1, { laborRoles, supplyTypes }),
    );
    setSelectedKey(added[0]?.key ?? null);
    setItems([...kept, ...added]);
    setIsArticlesPickerOpen(false);
  }

  function removeItem(index: number) {
    if (index === selectedIndex) setSelectedKey((items[index + 1] ?? items[index - 1])?.key ?? null);
    setItems((previous) => previous.filter((_, itemIndex) => itemIndex !== index));
  }

  const sealIndex = items.findIndex(item => metadataRecord(item.sourceMetadata).consumable === "thread");
  function changeSeal(method: string) {
    if (!method) {
      if (sealIndex >= 0) removeItem(sealIndex);
      return;
    }
    const next = {
      ...createEmptyItem(items.length + 1),
      title: method === "included" ? "Étanchéité filetée déjà comptée" :
        method === "cord" ? "Fil d’étanchéité" : "Pâte et filasse",
      unit: "liaison",
      defaultQuantity: items[sealIndex]?.defaultQuantity ?? "1",
      sourceMetadata: { consumable: "thread", method,
        ...(method === "included" ? { supply_reason: "included", labor_reason: "included" } : {}) },
    };
    setSelectedKey(next.key);
    if (sealIndex < 0) setItems(previous => [...previous.filter(item => !isBlankItem(item)), next]);
    else setItems(previous => previous.map((item, i) => i === sealIndex ? next : item));
  }

  function addMember() {
    if (items.length === 1 && isBlankItem(items[0])) setItems([]);
    setMembers((previous) => [
      ...previous,
      {
        key: `member-${Date.now()}-${previous.length + 1}`,
        childAssemblyId: "",
        quantity: "1",
      },
    ]);
  }

  function updateMember(index: number, patch: Partial<AssemblyDraftMember>) {
    setMembers((previous) =>
      previous.map((member, memberIndex) => (memberIndex === index ? { ...member, ...patch } : member)),
    );
  }

  function removeMember(index: number) {
    setMembers((previous) => previous.filter((_, memberIndex) => memberIndex !== index));
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError("Le nom de l'ouvrage est obligatoire.");
      return;
    }
    if (items.length > MAX_ASSEMBLY_LINES) {
      setValidationError("L'ouvrage ne peut pas contenir plus de 50 lignes.");
      return;
    }
    if (members.length > 20) {
      setValidationError("L'ouvrage ne peut pas contenir plus de 20 sous-ouvrages.");
      return;
    }
    if (items.length + members.length === 0) {
      setValidationError("L'ouvrage doit contenir au moins une ligne ou un sous-ouvrage.");
      return;
    }

    const payloadItems: AssemblyEditorInput["items"] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const title = item.title.trim();
      if (!title) {
        setValidationError(`La désignation de la ligne ${index + 1} est obligatoire.`);
        return;
      }

      payloadItems.push({
        title,
        unit: item.unit.trim() || null,
        kFo: Math.max(readFiniteNumber(item.kFo, 1), 0),
        kMo: Math.max(readFiniteNumber(item.kMo, 1), 0),
        laborRoleId: item.laborRoleId.trim() || null,
        supplyTypeId: item.supplyTypeId.trim() || null,
        defaultQuantity: readLineQuantity(item),
        laborHours: Math.max(readFiniteNumber(item.laborHours, 0), 0),
        position: index + 1,
        costType: item.costType,
        unitCostHtCents: Math.round(Math.max(readFiniteNumber(item.unitCostEuros, 0), 0) * 100),
        ...(item.lossCoeffBp ? { lossCoeffBp: item.lossCoeffBp } : {}),
        yieldValue: item.yieldValue.trim() ? Math.max(readFiniteNumber(item.yieldValue, 0), 0) : null,
        yieldUnit: item.yieldUnit.trim() || null,
        // Hours from the article's hours per unit: the line keeps them, which its hours may only round.
        sourceMetadata:
          item.laborHoursPerUnit !== null
            ? withLineHoursPerUnit(metadataRecord(item.sourceMetadata), item.laborHoursPerUnit)
            : item.sourceMetadata,
        productId: item.productId,
      });
    }

    const payloadMembers: AssemblyEditorInput["members"] = [];
    const selectedAssemblyIds = new Set<string>();

    for (let index = 0; index < members.length; index += 1) {
      const member = members[index];
      if (!member.childAssemblyId) {
        setValidationError(`Sélectionnez le sous-ouvrage de la ligne ${index + 1}.`);
        return;
      }
      if (selectedAssemblyIds.has(member.childAssemblyId)) {
        setValidationError("Un sous-ouvrage ne peut être ajouté qu'une fois.");
        return;
      }
      selectedAssemblyIds.add(member.childAssemblyId);
      payloadMembers.push({
        childAssemblyId: member.childAssemblyId,
        quantity: Math.max(readFiniteNumber(member.quantity, 1), 0),
        position: items.length + index + 1,
      });
    }

    setValidationError(null);
    await onSubmit({
      name: trimmedName,
      description: description.trim() || null,
      referenceCode: referenceCode.trim() || null,
      unit: assemblyUnit.trim() || null,
      items: payloadItems,
      members: payloadMembers,
    });
  }

  return (
    <Dialog
      open
      closeOnOutsidePress={false}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <DialogContent
        size="full"
        className="gap-0 overflow-hidden p-0 sm:max-w-[min(94rem,calc(100vw-2rem))] sm:p-0"
      >
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-card py-2 pr-(--reserve-dialog-close)">
          <DialogTitle className="sr-only">{modalTitle}</DialogTitle>
          <DialogDescription className="text-xs">Référentiel　›　Ouvrages　›　Composition</DialogDescription>
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h2 className={cn("min-w-0 truncate", style.heading)}>{name || modalTitle}</h2>
            <span className="text-xs font-medium text-info">
              {initialValue ? reviewLabels[initialValue.review?.state ?? "legacy"] : "Brouillon · hors devis"}
            </span>
            {referenceCode && (
              <span className="truncate font-mono text-xs text-muted-foreground">{referenceCode}</span>
            )}
          </div>
        </DialogHeader>

        <form
          id="assembly-editor-form"
          className="grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto bg-background p-2 sm:p-4"
          onSubmit={handleSubmit}
        >
          <Disclosure
            label="Identité de l’ouvrage"
            defaultOpen={!initialValue?.name.trim()}
            folds={!!name.trim()}
            className="rounded-control border border-border bg-surface px-4"
          >
            <div className="my-2 grid gap-4 md:grid-cols-2 xl:grid-cols-6">
              <div className="grid gap-2 md:col-span-2">
                <FieldLabel htmlFor="assembly-name">Nom de l&apos;ouvrage *</FieldLabel>
                <Input
                  id="assembly-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                />
              </div>
              <div className="grid gap-2">
                <FieldLabel htmlFor="assembly-reference-code">Code / référence</FieldLabel>
                <Input
                  id="assembly-reference-code"
                  value={referenceCode}
                  onChange={(event) => setReferenceCode(event.target.value)}
                  placeholder="Ex. MAC-CLOI-048"
                />
              </div>
              <div className="grid gap-2">
                <FieldLabel htmlFor="assembly-unit">Unité de l&apos;ouvrage</FieldLabel>
                <Input
                  id="assembly-unit"
                  value={assemblyUnit}
                  onChange={(event) => setAssemblyUnit(event.target.value)}
                  placeholder="u, ml, m²…"
                />
              </div>
              <div className="grid gap-2 md:col-span-2">
                <FieldLabel htmlFor="assembly-description">Description</FieldLabel>
                <Input
                  id="assembly-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="Optionnel"
                />
              </div>
            </div>
          </Disclosure>
          {initialValue?.review?.state === "validated" &&
            <p className="text-sm text-warning">Après enregistrement, les contrôles seront à reprendre avant réutilisation en devis.</p>}
          {!!initialValue?.review?.parents.length &&
            <p className="text-sm text-warning">Sous-kit utilisé dans {initialValue.review.parents.join(", ")}. Les devis existants gardent leurs valeurs.</p>}
          <AssemblyComposition
            costs={costs}
            total={directCostCents}
            hours={laborHours}
            kits={kits}
            membersCost={membersCost}
            unit={assemblyUnit}
            missingPrices={linesWithoutReferencePrice}
          >
            <AssemblyStrip
              kits={kits}
              items={items}
              index={selectedIndex}
              disabled={isSubmitting || isArticlesPickerOpen}
              select={selectItem}
              move={moveItem}
              addArticles={() => setIsArticlesPickerOpen(true)}
              canAdd={items.filter((item) => !isBlankItem(item)).length < MAX_ASSEMBLY_LINES}
            />
          </AssemblyComposition>
          <AssemblySupport
            items={items}
            members={members}
            unit={assemblyUnit}
            memberName={memberName}
            description={description}
            disabled={isSubmitting}
            apply={result => {
              setItems(result.items);
              setMembers(result.members);
              setDescription(result.description);
            }}
          />

          {isArticlesPickerOpen ? (
            <AssemblyArticlesPicker
              room={MAX_ASSEMBLY_LINES - items.filter((item) => !isBlankItem(item)).length}
              disabled={isSubmitting}
              onAdd={addArticles}
              onClose={() => setIsArticlesPickerOpen(false)}
            />
          ) : null}

          <div
            data-testid="assembly-items-grid"
            className={style.grid}
            role="region"
            aria-label="Lignes de l’ouvrage"
          >
            <div data-testid="assembly-items-header" className={style.head} aria-hidden="true">
              <span>Article · référence</span>
              <span>Qté · unité</span>
              <span className="text-info">Prix HT · famille</span>
              <span className="text-info">Fournitures</span>
              <span>Métier · taux</span>
              <span className="text-warning">H de réf.</span>
              <span className="text-warning">Pose totale</span>
              <span>Coût HT</span>
            </div>
            {items.map((item, index) => (
              <AssemblyCostRow
                key={item.key}
                item={item}
                index={index}
                selected={index === selectedIndex}
                cost={costs.lines[index]}
                laborRoles={laborRoles}
                supplyTypes={supplyTypes}
                disabled={isSubmitting}
                remove={() => removeItem(index)}
                select={() => setSelectedKey(item.key)}
                update={(patch) => updateItem(index, patch)}
              />
            ))}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2">
              <Button
                type="button"
                variant="ghost"
                leftIcon={<PlusIcon aria-hidden="true" />}
                onClick={addItem}
                disabled={isSubmitting || items.length >= MAX_ASSEMBLY_LINES}
              >
                Ajouter une ligne
              </Button>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                Étanchéité filetée
                <NativeSelect size="sm" className="w-auto"
                  value={sealIndex < 0 ? "" : String(metadataRecord(items[sealIndex].sourceMetadata).method)}
                  disabled={isSubmitting || (sealIndex < 0 && items.length >= MAX_ASSEMBLY_LINES)}
                  onChange={event => changeSeal(event.target.value)}>
                  <option value="">Aucun ajout</option>
                  <option value="pack">Pâte et filasse</option>
                  <option value="cord">Fil d’étanchéité</option>
                  <option value="included">Déjà comptée ailleurs</option>
                </NativeSelect>
              </label>
              {sealIndex >= 0 && <span className="text-xs text-muted-foreground">
                {metadataRecord(items[sealIndex].sourceMetadata).method === "included"
                  ? "Aucun supplément. " : "Précisez le nombre de liaisons et le prix par liaison. "}
                Changer de méthode remplace cette ligne.
              </span>}
              <span className="text-xs text-muted-foreground">
                K FO · pertes et transport　 K MO · difficulté de pose
              </span>
            </div>
          </div>

          <section className="rounded-control border border-border bg-surface p-4">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Sous-ouvrages</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Références vivantes dans la bibliothèque d&apos;ouvrages, limitées à deux niveaux.
                </p>
              </div>
              <Button
                variant="outline"
                leftIcon={<PlusIcon aria-hidden="true" />}
                onClick={addMember}
                disabled={isSubmitting || members.length >= 20}
              >
                Ajouter un sous-ouvrage
              </Button>
            </div>

            {members.length === 0 ? (
              <p className="rounded-control border border-dashed border-border-strong bg-surface px-4 py-4 text-sm text-muted-foreground">
                Aucun sous-ouvrage. Vous pouvez composer cet ouvrage à partir d&apos;ouvrages existants de la
                bibliothèque.
              </p>
            ) : (
              <div className="grid gap-2">
                {members.map((member, index) => {
                  const storedChild = initialValue?.members?.find(
                    (candidate) => candidate.child_assembly_id === member.childAssemblyId,
                  )?.child_assembly;
                  const hasStoredChoice =
                    storedChild && !availableAssemblies.some((candidate) => candidate.id === storedChild.id);
                  return (
                    <div
                      key={member.key}
                      className={cn(style.kitRow, "grid gap-2 rounded-control p-4 md:grid-cols-[minmax(200px,1fr)_120px_140px_auto] md:items-end")}
                    >
                      <div className="grid gap-2">
                        <div className="flex flex-wrap items-center gap-2"><ComponentKind kit />
                          <FieldLabel htmlFor={`assembly-member-${index}`}>Ouvrage réutilisable</FieldLabel>
                        </div>
                        <NativeSelect
                          id={`assembly-member-${index}`}
                          value={member.childAssemblyId}
                          onChange={(event) =>
                            updateMember(index, {
                              childAssemblyId: event.target.value,
                            })
                          }
                          required
                        >
                          <option value="">Sélectionner un ouvrage</option>
                          {hasStoredChoice ? <option value={storedChild.id}>{storedChild.name}</option> : null}
                          {availableAssemblies
                            .filter((candidate) => candidate.id !== initialValue?.id)
                            .map((candidate) => (
                              <option
                                key={candidate.id}
                                value={candidate.id}
                                disabled={members.some(
                                  (selected, selectedIndex) =>
                                    selectedIndex !== index && selected.childAssemblyId === candidate.id,
                                )}
                              >
                                {candidate.referenceCode
                                  ? `${candidate.referenceCode} — ${candidate.name}`
                                  : candidate.name}
                                {candidate.review && candidate.review.state !== "legacy" ? " · " + reviewLabels[candidate.review.state] : ""}
                              </option>
                            ))}
                        </NativeSelect>
                      </div>
                      <div className="grid gap-2">
                        <FieldLabel htmlFor={`assembly-member-quantity-${index}`}>Quantité</FieldLabel>
                        <Input
                          id={`assembly-member-quantity-${index}`}
                          className="text-right tabular-nums"
                          type="number"
                          min={0}
                          step="0.001"
                          value={member.quantity}
                          onChange={(event) =>
                            updateMember(index, {
                              quantity: event.target.value,
                            })
                          }
                          required
                        />
                      </div>
                      <div className="grid gap-2">
                        <span className="text-sm font-medium">Coût intégré</span>
                        <output className="flex h-(--density-input-h) items-center justify-end rounded-control bg-surface-subtle px-4 font-semibold tabular-nums text-foreground ring-1 ring-inset ring-border">
                          {formatAssemblyAmount(kits[index].cost, kits[index].incomplete)}
                        </output>
                      </div>
                      <Button
                        variant="danger"
                        size="lg"
                        onClick={() => removeMember(index)}
                        disabled={isSubmitting}
                        aria-label={`Retirer le sous-ouvrage ${index + 1}`}
                      >
                        Retirer
                      </Button>
                      {member.childAssemblyId && <div className="col-span-full">
                        <KitContents key={member.childAssemblyId} id={member.childAssemblyId} />
                        <p className="mt-1 text-xs text-muted-foreground">Pour chiffrer ce sous-kit à part, retirez-le ici puis ajoutez-le séparément au devis.</p>
                      </div>}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </form>

        <DialogFooter className="mt-0 shrink-0 flex-row flex-wrap justify-end border-t border-border px-card py-2">
          {validationError || error ? (
            <Alert
              className="mr-auto max-h-[20dvh] w-full overflow-y-auto sm:w-auto sm:max-w-[55%]"
              variant="danger"
            >
              {validationError ?? error}
            </Alert>
          ) : null}
          <Button variant="outline" size="lg" onClick={onClose} disabled={isSubmitting}>
            Annuler
          </Button>
          <Button type="submit" form="assembly-editor-form" size="lg" loading={isSubmitting}>
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
