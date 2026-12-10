"use client";

import { useEffect, useMemo, useState } from "react";

import { AssemblyCatalogueInput } from "@/components/estimates/AssemblyCatalogueSearch";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { EstimateAssemblyLaborRole } from "@/lib/estimates/assemblies-client";
import { readArticleLayingValues } from "@/lib/estimates/assembly-article-link";
import {
  articleDimension,
  buildVariantItems,
  type DimensionVariantProposal,
  type VariantArticle,
  type VariantCellChoice,
} from "@/lib/estimates/assembly-dimension-variants";
import {
  createDimensionVariants,
  fetchDimensionVariantProposal,
} from "@/lib/estimates/assembly-dimension-variants-client";
import type { DimensionVariantsCreation } from "@/lib/estimates/assembly-dimension-variants-contract";
import { computeAssemblyMetrics } from "@/lib/estimates/assembly-metrics";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";

type Props = {
  assembly: { id: string; name: string };
  laborRoles: ReadonlyArray<Pick<EstimateAssemblyLaborRole, "id" | "hourly_rate_cents">>;
  onClose: () => void;
  onCreated: (outcome: DimensionVariantsCreation) => void;
};

type CellDraft = { productId: string | null; quantity: string };

const cellKey = (lineId: string, dimension: string) => `${lineId}|${dimension}`;

function formatQuantity(value: number | null) {
  return value === null ? "" : String(value).replace(".", ",");
}

/** A typed quantity: empty is none; null when unreadable. */
function readQuantity(value: string): { ok: true; quantity: number | null } | { ok: false } {
  const normalized = value.trim().replace(",", ".");
  if (normalized === "") return { ok: true, quantity: null };
  const quantity = Number(normalized);
  return Number.isFinite(quantity) && quantity >= 0 ? { ok: true, quantity } : { ok: false };
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count > 1 ? many : one}`;
}

/** A catalogue search result as the grid reads it (the search returns every column of the article). */
function toVariantArticle(item: Record<string, unknown> & { id: string; designation: string }): VariantArticle {
  const laying = readArticleLayingValues(item);
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    id: item.id,
    reference: text(item.reference),
    workbook_source_reference: text(item.workbook_source_reference),
    designation: item.designation,
    material: text(item.material),
    dimensions: text(item.dimensions),
    unit: text(item.unit),
    unit_price_cents: typeof item.unit_price_cents === "number" ? item.unit_price_cents : 0,
    reference_price_validation_id: text(item.reference_price_validation_id),
    ...laying,
  };
}

type ProposalLine = DimensionVariantProposal["lines"][number];

/** A cell of a line to decline left without article: the kit gets a free line « à choisir ». */
function isToChoose(line: ProposalLine, draft: CellDraft) {
  return line.treatment === "declined" && draft.productId === null;
}

/** A cell that still holds the model's article of another size than the model's: kept, to check. */
function isOtherDimensionKept(line: ProposalLine, cell: ProposalLine["cells"][number], draft: CellDraft) {
  return cell.status === "other_dimension" && draft.productId !== null && draft.productId === line.product_id;
}

/** What the grid keeps for each line in one size; an unreadable quantity counts as the model's until corrected. */
function choicesFor(lines: DimensionVariantProposal["lines"], cells: Record<string, CellDraft>, dimension: string) {
  const choices = new Map<string, VariantCellChoice>();
  for (const line of lines) {
    const draft = cells[cellKey(line.model_item_id, dimension)];
    const quantity = draft ? readQuantity(draft.quantity) : { ok: true as const, quantity: line.quantity };
    choices.set(line.model_item_id, {
      model_item_id: line.model_item_id,
      product_id: draft ? draft.productId : line.product_id,
      quantity: quantity.ok ? quantity.quantity : line.quantity,
    });
  }
  return choices;
}

/**
 * « Décliner sur d'autres dimensions »: the model kit's lines × the sizes proposed. Each cell shows the article found
 * in that size, or « À choisir » when none or several are (a candidate, the model's article or any validated article
 * of the catalogue can be chosen; left as it is, the kit gets a free line flagged « sans prix de référence »), or the
 * model's article of another size than the model's, kept by default and flagged to check; and the quantity, the
 * model's by default, with the rounded hours it gives. The kits created are independent of the model; its
 * sub-ouvrages are repeated as they are, outside the cost shown.
 */
export function AssemblyDimensionVariantsDialog({ assembly, laborRoles, onClose, onCreated }: Props) {
  const [proposal, setProposal] = useState<DimensionVariantProposal | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<Record<string, string>>({});
  const [cells, setCells] = useState<Record<string, CellDraft>>({});
  const [pickedArticles, setPickedArticles] = useState<Map<string, VariantArticle>>(new Map());
  const [choosing, setChoosing] = useState<{ lineId: string; dimension: string } | null>(null);
  const [search, setSearch] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchDimensionVariantProposal(assembly.id, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setProposal(next);
        setIncluded(new Set(next.dimensions.map((dimension) => dimension.key)));
        setNames(Object.fromEntries(next.dimensions.map((dimension) => [dimension.key, dimension.name])));
        const drafts: Record<string, CellDraft> = {};
        for (const line of next.lines) {
          for (const cell of line.cells) {
            drafts[cellKey(line.model_item_id, cell.dimension)] = { productId: cell.product_id, quantity: formatQuantity(line.quantity) };
          }
        }
        setCells(drafts);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : "Impossible de préparer la déclinaison du kit.");
      });
    return () => controller.abort();
  }, [assembly.id]);

  const articlesById = useMemo(() => {
    const map = new Map<string, VariantArticle>(pickedArticles);
    for (const article of proposal?.articles ?? []) map.set(article.id, article);
    return map;
  }, [proposal, pickedArticles]);
  const laborRoleIds = useMemo(() => new Set(laborRoles.map((role) => role.id)), [laborRoles]);
  const laborRates = useMemo(() => new Map(laborRoles.map((role) => [role.id, role.hourly_rate_cents])), [laborRoles]);

  const dimensions = proposal?.dimensions ?? [];
  const lines = proposal?.lines ?? [];
  const chosenDimensions = dimensions.filter((dimension) => included.has(dimension.key));

  // Each kit's cost of its lines, and the rounded-hours note of each line (by model line).
  const kitByDimension = useMemo(() => {
    const kits = new Map<string, { cost: number; roundedHours: Map<string, string> }>();
    if (!proposal) return kits;
    for (const dimension of proposal.dimensions) {
      const { items, roundedHours } = buildVariantItems({
        lines: proposal.model_lines,
        choices: choicesFor(proposal.lines, cells, dimension.key),
        articlesById,
        laborRoleIds,
        dimensionLabel: dimension.label,
        modelAssemblyId: proposal.model.id,
      });
      kits.set(dimension.key, {
        cost: computeAssemblyMetrics(items, laborRates).directCostCents,
        roundedHours: new Map(roundedHours.map((entry) => [entry.model_item_id, entry.message])),
      });
    }
    return kits;
  }, [proposal, cells, articlesById, laborRoleIds, laborRates]);

  function updateCell(lineId: string, dimension: string, patch: Partial<CellDraft>) {
    const key = cellKey(lineId, dimension);
    setCells((previous) => ({ ...previous, [key]: { ...previous[key], ...patch } }));
  }

  function chooseArticle(article: VariantArticle | null) {
    if (!choosing) return;
    if (article && !articlesById.has(article.id)) {
      setPickedArticles((previous) => new Map(previous).set(article.id, article));
    }
    updateCell(choosing.lineId, choosing.dimension, { productId: article?.id ?? null });
    setChoosing(null);
    setSearch("");
  }

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dimension of chosenDimensions) {
      const name = (names[dimension.key] ?? "").trim();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
  }, [chosenDimensions, names]);

  async function handleSubmit() {
    if (!proposal) return;
    setSubmitError(null);
    const kits = [];
    for (const dimension of chosenDimensions) {
      const name = (names[dimension.key] ?? "").trim();
      if (!name) {
        setSubmitError(`Donnez un nom au kit ${dimension.label}.`);
        return;
      }
      const kitLines = [];
      for (const [index, line] of proposal.lines.entries()) {
        const draft = cells[cellKey(line.model_item_id, dimension.key)];
        const quantity = readQuantity(draft?.quantity ?? formatQuantity(line.quantity));
        if (!quantity.ok) {
          setSubmitError(`La quantité de la ligne ${index + 1} en ${dimension.label} n’est pas un nombre positif.`);
          return;
        }
        kitLines.push({ model_item_id: line.model_item_id, product_id: draft ? draft.productId : line.product_id, quantity: quantity.quantity });
      }
      kits.push({ dimension: dimension.label, name, lines: kitLines });
    }
    setIsSubmitting(true);
    try {
      onCreated(await createDimensionVariants(proposal.model.id, { kits }));
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Impossible de créer les kits déclinés.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const choosingLine = choosing ? lines.find((line) => line.model_item_id === choosing.lineId) : undefined;
  const choosingCell = choosingLine?.cells.find((cell) => cell.dimension === choosing?.dimension);
  const choosingDimension = dimensions.find((dimension) => dimension.key === choosing?.dimension);
  const modelArticle = choosingLine?.product_id ? articlesById.get(choosingLine.product_id) : undefined;
  const available = proposal !== null && proposal.unavailable_reason === null && dimensions.length > 0;

  // What is left to settle in the kits to create: cells without article, model's articles of another size to check,
  // quantities changed by hand.
  const toChooseByDimension = new Map<string, number>();
  let toCheckCount = 0;
  let modifiedQuantities = 0;
  for (const line of lines) {
    for (const cell of line.cells) {
      const draft = cells[cellKey(line.model_item_id, cell.dimension)];
      if (!draft || !included.has(cell.dimension)) continue;
      if (isToChoose(line, draft)) {
        toChooseByDimension.set(cell.dimension, (toChooseByDimension.get(cell.dimension) ?? 0) + 1);
      }
      if (isOtherDimensionKept(line, cell, draft)) toCheckCount += 1;
      if (draft.quantity.trim() !== formatQuantity(line.quantity)) modifiedQuantities += 1;
    }
  }
  const toChooseCount = [...toChooseByDimension.values()].reduce((sum, count) => sum + count, 0);
  const members = proposal?.members ?? [];

  return (
    <Dialog
      open
      closeOnOutsidePress={false}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <DialogContent size="full" className="gap-0 overflow-hidden p-0 sm:max-w-6xl sm:p-0">
        <DialogHeader className="shrink-0 border-b border-border px-card py-section-y pr-(--reserve-dialog-close)">
          <DialogTitle>Décliner sur d’autres dimensions</DialogTitle>
          <DialogDescription>
            {proposal?.model.dimension
              ? `« ${assembly.name} » est en ${proposal.model.dimension.label}. Chaque dimension cochée crée un kit indépendant, où chaque article est remplacé par le même article dans cette dimension.`
              : `Créer les kits de « ${assembly.name} » dans d’autres dimensions.`}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 sm:p-6">
          {loadError ? <Alert variant="danger">{loadError}</Alert> : null}
          {!proposal && !loadError ? (
            <p role="status" className="text-sm text-muted-foreground">Recherche des articles dans les autres dimensions…</p>
          ) : null}
          {proposal && !available ? (
            <Alert variant="info">{proposal.unavailable_reason ?? "Aucune autre dimension n’est proposée pour ce kit."}</Alert>
          ) : null}

          {available ? (
            <>
              <p className="text-sm text-muted-foreground">
                Une case « À choisir » n’a pas d’article sûr : choisissez-le, ou laissez-la, le kit aura alors une ligne
                libre à 0 € signalée « sans prix de référence ». Une case « Article du modèle, autre dimension » garde
                l’article du modèle, qui n’est pas dans sa dimension (réduction, robinet d’une autre dimension) :
                vérifiez-la. Une quantité modifiée est surlignée.
              </p>
              {members.length > 0 ? (
                <Alert variant="info">
                  {`Sous-ouvrages repris tels quels dans chaque kit : ${members
                    .map((member) => `${member.name} (× ${formatQuantity(member.quantity)})`)
                    .join(", ")}. Le déboursé affiché ne les compte pas.`}
                </Alert>
              ) : null}
              <div className="max-w-full overflow-x-auto rounded-control border border-border" role="region" aria-label="Grille de déclinaison" tabIndex={0}>
                <table className="w-max min-w-full border-collapse text-sm">
                  <caption className="sr-only">Lignes du kit par dimension</caption>
                  <thead>
                    <tr className="bg-surface-subtle align-top">
                      <th scope="col" className="sticky left-0 z-1 w-64 min-w-64 border-r border-b border-border bg-surface-subtle px-2 py-2 text-left font-semibold">
                        {`Ligne du modèle (${proposal.model.dimension?.label ?? ""})`}
                      </th>
                      {dimensions.map((dimension) => {
                        const name = names[dimension.key] ?? "";
                        const taken = dimension.name_taken && name.trim() === dimension.name;
                        const duplicate = included.has(dimension.key) && duplicateNames.has(name.trim());
                        return (
                          <th key={dimension.key} scope="col" className="w-52 min-w-52 border-b border-l border-border px-2 py-2 text-left font-normal">
                            <label className="flex items-center gap-2 font-semibold text-foreground">
                              <input
                                type="checkbox"
                                className="size-4 accent-primary"
                                aria-label={`Créer le kit ${dimension.label}`}
                                checked={included.has(dimension.key)}
                                disabled={isSubmitting}
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  setIncluded((previous) => {
                                    const next = new Set(previous);
                                    if (checked) next.add(dimension.key);
                                    else next.delete(dimension.key);
                                    return next;
                                  });
                                }}
                              />
                              {dimension.label}
                            </label>
                            <Input
                              size="sm"
                              className="mt-2"
                              aria-label={`Nom du kit ${dimension.label}`}
                              value={name}
                              disabled={isSubmitting || !included.has(dimension.key)}
                              onChange={(event) => setNames((previous) => ({ ...previous, [dimension.key]: event.target.value }))}
                            />
                            {taken ? (
                              <p className="mt-1 text-xs font-medium text-warning">Un ouvrage porte déjà ce nom : ce kit ne sera pas créé.</p>
                            ) : duplicate ? (
                              <p className="mt-1 text-xs font-medium text-warning">Nom en double : un seul de ces kits sera créé.</p>
                            ) : null}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const lineArticle = line.product_id ? articlesById.get(line.product_id) : undefined;
                      return (
                        <tr key={line.model_item_id} className="align-top">
                          <th scope="row" className="sticky left-0 z-1 border-r border-b border-border bg-surface px-2 py-2 text-left font-normal">
                            <span className="block font-medium text-foreground">{`${index + 1}. ${line.title}`}</span>
                            <span className="block text-xs text-muted-foreground">
                              {[lineArticle?.reference, lineArticle ? articleDimension(lineArticle)?.label : null, `Qté ${formatQuantity(line.quantity) || "—"}`].filter(Boolean).join(" · ")}
                            </span>
                          </th>
                          {line.cells.map((cell) => {
                            const dimension = dimensions.find((entry) => entry.key === cell.dimension)!;
                            const draft = cells[cellKey(line.model_item_id, cell.dimension)] ?? { productId: cell.product_id, quantity: formatQuantity(line.quantity) };
                            const article = draft.productId ? articlesById.get(draft.productId) : undefined;
                            const modified = draft.quantity.trim() !== formatQuantity(line.quantity);
                            const isSame = line.treatment === "copied" || (draft.productId !== null && draft.productId === line.product_id);
                            const toCheck = isOtherDimensionKept(line, cell, draft);
                            const roundedHours = kitByDimension.get(cell.dimension)?.roundedHours.get(line.model_item_id);
                            const label = `ligne ${index + 1}, ${dimension.label}`;
                            return (
                              <td
                                key={cell.dimension}
                                data-modified={modified ? "true" : undefined}
                                className={cn(
                                  "border-b border-l border-border px-2 py-2",
                                  !included.has(cell.dimension) && "opacity-50",
                                  isToChoose(line, draft) && "bg-warning-subtle",
                                  toCheck && "bg-info-subtle"
                                )}
                              >
                                {toCheck ? (
                                  <Badge variant="info" size="sm" className="mb-1">Article du modèle, autre dimension</Badge>
                                ) : null}
                                {line.treatment === "copied" ? (
                                  <span className="block text-xs text-muted-foreground">Identique au modèle</span>
                                ) : article ? (
                                  <span className="block">
                                    <span className="block font-mono text-xs text-muted-foreground">
                                      {article.reference ?? (isSame ? "Article du modèle" : "Article")}
                                    </span>
                                    <span className="line-clamp-2 text-xs text-foreground" title={article.designation}>{article.designation}</span>
                                  </span>
                                ) : (
                                  <Badge variant="warning" size="sm">À choisir</Badge>
                                )}
                                {line.treatment === "declined" ? (
                                  <Button
                                    variant="link"
                                    size="xs"
                                    className="px-0 text-xs"
                                    disabled={isSubmitting}
                                    aria-label={`${article ? "Changer" : "Choisir"} l’article, ${label}`}
                                    onClick={() => {
                                      setChoosing({ lineId: line.model_item_id, dimension: cell.dimension });
                                      setSearch("");
                                    }}
                                  >
                                    {article ? "Changer" : cell.candidate_ids.length > 1 ? `Choisir (${cell.candidate_ids.length} possibles)` : "Choisir"}
                                  </Button>
                                ) : null}
                                <Input
                                  size="sm"
                                  inputMode="decimal"
                                  className={cn("mt-1 h-8 w-24 text-right tabular-nums", modified && "border-info bg-info-subtle font-semibold")}
                                  aria-label={`Quantité, ${label}`}
                                  value={draft.quantity}
                                  disabled={isSubmitting}
                                  onChange={(event) => updateCell(line.model_item_id, cell.dimension, { quantity: event.target.value })}
                                />
                                {modified ? <span className="sr-only">Quantité modifiée</span> : null}
                                {roundedHours ? (
                                  <p className="mt-1 max-w-48 text-xs font-medium text-warning">{roundedHours}</p>
                                ) : null}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-surface-subtle">
                      <th scope="row" className="sticky left-0 z-1 border-r border-border bg-surface-subtle px-2 py-2 text-left font-semibold">
                        {members.length > 0 ? "Déboursé des lignes, hors sous-ouvrages" : "Déboursé des lignes"}
                      </th>
                      {dimensions.map((dimension) => (
                        <td key={dimension.key} className="border-l border-border px-2 py-2 text-right font-semibold tabular-nums">
                          {formatEUR(kitByDimension.get(dimension.key)?.cost ?? 0)}
                          {toChooseByDimension.get(dimension.key) ? (
                            <span className="block text-xs font-normal text-warning">à compléter</span>
                          ) : null}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>

              {choosing && choosingLine && choosingDimension ? (
                <section
                  aria-labelledby="dimension-variant-chooser-title"
                  className="grid gap-4 rounded-control border border-border bg-surface-subtle p-4"
                >
                  <h3 id="dimension-variant-chooser-title" className="text-sm font-semibold text-foreground">
                    {`« ${choosingLine.title} » en ${choosingDimension.label}`}
                  </h3>
                  {choosingCell?.status === "other_dimension" ? (
                    <p className="text-xs text-muted-foreground">
                      {`L’article du modèle est en ${(modelArticle ? articleDimension(modelArticle)?.label : null) ?? "une autre dimension"}, pas en ${proposal?.model.dimension?.label ?? ""} : gardez-le, ou choisissez l’article que ce kit demande.`}
                    </p>
                  ) : null}
                  {choosingCell && choosingCell.candidate_ids.length > 0 ? (
                    <ul className="grid gap-1">
                      {choosingCell.candidate_ids.map((id) => {
                        const candidate = articlesById.get(id);
                        if (!candidate) return null;
                        return (
                          <li key={id}>
                            <Button variant="outline" size="sm" onClick={() => chooseArticle(candidate)}>
                              {`${candidate.designation}${candidate.reference ? ` (${candidate.reference})` : ""} · ${candidate.unit ?? ""} · ${formatEUR(candidate.unit_price_cents)}`}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {choosingCell?.status === "other_dimension"
                        ? "Aucun autre article de même code ou de même désignation dans la même unité."
                        : "Aucun article de même code ou de même désignation dans cette dimension."}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {modelArticle ? (
                      <Button variant="outline" size="sm" onClick={() => chooseArticle(modelArticle)}>
                        {`Garder l’article du modèle${modelArticle.reference ? ` (${modelArticle.reference})` : ""}`}
                      </Button>
                    ) : null}
                    <Button variant="ghost" size="sm" onClick={() => chooseArticle(null)}>
                      Laisser à choisir
                    </Button>
                  </div>
                  <div className="grid gap-1">
                    <label htmlFor="dimension-variant-search" className="text-xs font-medium text-foreground">
                      Ou rechercher un article validé du catalogue
                    </label>
                    <AssemblyCatalogueInput
                      id="dimension-variant-search"
                      className="max-w-md"
                      value={search}
                      searchEnabled
                      onChange={setSearch}
                      onSelect={(item) => chooseArticle(toVariantArticle(item as unknown as Record<string, unknown> & { id: string; designation: string }))}
                    />
                  </div>
                  <div>
                    <Button variant="ghost" size="sm" onClick={() => setChoosing(null)}>
                      Fermer
                    </Button>
                  </div>
                </section>
              ) : null}
            </>
          ) : null}

          {available && chosenDimensions.length > 0 ? (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {[
                plural(toChooseCount, "case sans article", "cases sans article"),
                toCheckCount > 0
                  ? plural(toCheckCount, "case à vérifier (article du modèle, autre dimension)", "cases à vérifier (article du modèle, autre dimension)")
                  : null,
                `${plural(modifiedQuantities, "quantité modifiée", "quantités modifiées")} dans les kits à créer.`,
              ].filter(Boolean).join(", ")}
            </p>
          ) : null}
          {submitError ? <Alert variant="danger">{submitError}</Alert> : null}
        </div>

        <DialogFooter className="mt-0 shrink-0 border-t border-border px-card py-section-y">
          <Button variant="outline" size="lg" onClick={onClose} disabled={isSubmitting}>
            {available ? "Annuler" : "Fermer"}
          </Button>
          {available ? (
            <Button size="lg" loading={isSubmitting} disabled={chosenDimensions.length === 0} onClick={() => void handleSubmit()}>
              {`Créer ${plural(chosenDimensions.length, "kit", "kits")}`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
