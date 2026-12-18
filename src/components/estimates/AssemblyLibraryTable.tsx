"use client";

import { Fragment, useRef, useState } from "react";
import {
  BoxesIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
  LayersIcon,
  MessageSquareTextIcon,
  PencilIcon,
  Trash2Icon,
  TypeIcon,
} from "lucide-react";

import { EditCellButton } from "@/components/data-table/EditCellButton";
import reading from "@/components/estimates/estimate-reading.module.css";
import { ProductEditLink } from "@/components/products/ProductEditLink";
import { UiText } from "@/components/i18n/ui-copy";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type {
  EstimateAssemblyDetail,
  EstimateAssemblyLaborRole,
  EstimateAssemblySummary,
  EstimateAssemblySupplyType,
} from "@/lib/estimates/assemblies-client";
import { AssemblyIllustration } from "./AssemblyIllustration";
import { formatHourlyRate } from "./assembly-editor-draft";
import { isArticleToChooseLine } from "@/lib/estimates/assembly-article-link";
import { formatAssemblyTargetPrice } from "@/lib/estimates/assembly-target-price";
import { formatEUR, quantityAmountCents } from "@/lib/money";
import { ComponentKind, KitContents } from "./AssemblyKitContents";
import { awaitingReview, reviewLabels } from "@/lib/estimates/assembly-review";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AssemblyColumnFilter, columns, type ColumnFilters } from "./AssemblyColumnFilter";
import { computeAssemblyMetrics } from "@/lib/estimates/assembly-metrics";

type AssemblyLibraryTableProps = {
  filters?: ColumnFilters;
  hasQuery?: boolean;
  onFilter?: (filters: ColumnFilters) => void;
  assemblies: EstimateAssemblySummary[];
  busyAssemblyId: string | null;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes?: EstimateAssemblySupplyType[];
  refreshedAssemblies?: Readonly<Record<string, EstimateAssemblyDetail>>;
  onEdit: (assembly: EstimateAssemblySummary) => void;
  onReview?: (assembly: EstimateAssemblySummary) => void;
  onRename: (assembly: EstimateAssemblySummary) => void;
  onDuplicate: (assembly: EstimateAssemblySummary) => void;
  /** « Décliner sur d'autres dimensions »: the kits of the model's family in other sizes. */
  onDecline?: (assembly: EstimateAssemblySummary) => void;
  onDelete: (assembly: EstimateAssemblySummary) => void;
  loadAssembly: (assemblyId: string) => Promise<EstimateAssemblyDetail>;
};

function formatDate(dateIso: string) {
  const parsed = new Date(dateIso);
  if (Number.isNaN(parsed.getTime())) return "-";
  const day = String(parsed.getDate()).padStart(2, "0");
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const year = parsed.getFullYear();
  return `${day}/${month}/${year}`;
}

function formatNumber(value: number | null | undefined, fallback = "-") {
  if (value === null || value === undefined) return fallback;
  return new Intl.NumberFormat("fr-FR", {
    maximumFractionDigits: 2,
  }).format(value);
}
function formatCurrency(cents: number | null | undefined) {
  return formatEUR(cents ?? 0);
}

function computePreviewMetrics(
  detail: EstimateAssemblyDetail,
  laborRoles: EstimateAssemblyLaborRole[],
) {
  const metrics = computeAssemblyMetrics(
    detail.items.map(({ default_quantity, unit_cost_ht_cents, cost_type, h_mo, k_fo, k_mo, labor_role_id }) => ({
      default_quantity: default_quantity ?? 1, unit_cost_ht_cents, cost_type, h_mo, k_fo, k_mo, labor_role_id,
    })),
    new Map(laborRoles.map((role) => [role.id, role.hourly_rate_cents])),
  );
  let directCostCents = metrics.directCostCents;
  let laborHours = metrics.laborHours ?? 0;

  (detail.members ?? []).forEach((member) => {
    const quantity = Math.max(member.quantity, 0);
    const child = member.child_assembly;
    if (!child) return;
    directCostCents += quantityAmountCents(quantity, child.ds_cents);
    laborHours += quantity * (child.avg_time_hours ?? 0);
  });

  return {
    directCostCents,
    laborHours,
  };
}

function formatCostType(value: EstimateAssemblyDetail["items"][number]["cost_type"]) {
  switch (value) {
    case "labor":
      return "Main-d’œuvre";
    case "equipment":
      return "Matériel";
    case "subcontract":
      return "Sous-traitance";
    default:
      return "Fourniture";
  }
}

function formatLineCount(count: number) {
  return count + " " + (count === 1 ? "ligne" : "lignes");
}

function formatContentCount(lineCount: number, memberCount: number) {
  if (!memberCount) return formatLineCount(lineCount);
  const members = memberCount + (memberCount === 1 ? " sous-kit" : " sous-kits");
  return lineCount ? formatLineCount(lineCount) + " · " + members : members;
}

/** The ouvrage's direct cost for one unit, « 47,14 € / ml ». */
function formatDirectCost(assembly: EstimateAssemblySummary) {
  if (assembly.directCostCents === undefined) return "-";
  const unit = assembly.unit?.trim();
  return unit ? `${formatCurrency(assembly.directCostCents)} / ${unit}` : formatCurrency(assembly.directCostCents);
}

function formatLinesWithoutReferencePrice(count: number) {
  return `${count} sans prix de référence`;
}

function formatLegacyGeneratedText(value: string) {
  return value
    .replace(
      /^Ouvrage compose genere depuis /,
      "Ouvrage composé généré depuis ",
    )
    .replace(/^Main d'oeuvre - /, "Main-d’œuvre – ")
    .replace(/^Materiel de pose - /, "Matériel de pose – ");
}

function LaborRate({ roles, id }: { roles: EstimateAssemblyLaborRole[]; id: string | null }) {
  const role = roles.find((item) => item.id === id);
  if (!role) return id ? "Métier indisponible" : "—";
  return <>{role.name}<span className="block text-xs">{formatHourlyRate(role.hourly_rate_cents)}</span></>;
}

type AssemblyContentPreviewProps = {
  assembly: EstimateAssemblySummary;
  detail: EstimateAssemblyDetail | undefined;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes?: EstimateAssemblySupplyType[];
  isLoading: boolean;
  error: string | undefined;
  onRetry: () => void;
};

function AssemblyContentPreview({
  assembly,
  laborRoles,
  supplyTypes,
  detail,
  isLoading,
  error,
  onRetry,
}: AssemblyContentPreviewProps) {
  const metrics = detail ? computePreviewMetrics(detail, laborRoles) : null;

  return (
    <div className={reading.libraryPreview}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className={reading.panelTitle}>
          Contenu de l&apos;ouvrage
        </p>
        <Badge variant="outline">
          {formatContentCount(
            detail?.items.length ?? assembly.itemCount,
            detail?.members?.length ?? assembly.memberCount ?? 0
          )}
        </Badge>
      </div>

      <div className="mb-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-control border border-border bg-surface px-4 py-2">
          <span className="text-xs text-muted-foreground">Référence</span>
          <p className="mt-1 font-mono text-sm font-semibold text-foreground">
            {detail?.referenceCode ?? assembly.referenceCode ?? assembly.id.slice(0, 8)}
          </p>
        </div>
        <div className="rounded-control border border-border bg-surface px-4 py-2">
          <span className="text-xs text-muted-foreground">Coût direct</span>
          <p className="mt-1 text-sm font-semibold text-foreground">
            {formatCurrency(metrics?.directCostCents ?? assembly.directCostCents)}
          </p>
        </div>
        <div className="rounded-control border border-border bg-surface px-4 py-2">
          <span className="text-xs text-muted-foreground">Temps MO total</span>
          <p className="mt-1 text-sm font-semibold text-foreground">
            {formatNumber(metrics?.laborHours ?? assembly.averageTimeHours, "0")} h
          </p>
        </div>
        <div className="rounded-control border border-border bg-surface px-4 py-2">
          <span className="text-xs text-muted-foreground">Prix cible</span>
          <p className="mt-1 text-sm font-semibold text-foreground">
            {formatAssemblyTargetPrice(
              detail?.targetPriceCents ?? assembly.targetPriceCents
            )}
          </p>
        </div>
      </div>

      {!isLoading && !error && detail?.members?.length ? (
        <div
          className={reading.previewTableFrame}
          role="region"
          aria-label={`Sous-ouvrages de ${assembly.name}`}
          tabIndex={0}
        >
          <table className={reading.libraryTable} role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Sous-ouvrage</th>
                <th scope="col" role="columnheader">Référence</th>
                <th scope="col" role="columnheader">Quantité</th>
                <th scope="col" role="columnheader">Coût intégré</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {[...detail.members]
                .sort((first, second) => first.position - second.position)
                .map((member) => (
                  <tr className={`${reading.libraryRow} ${reading.previewRow}`} key={member.id} role="row">
                    <td role="cell" className="font-semibold text-foreground">
                      <ComponentKind kit /> {member.child_assembly?.name ?? "Ouvrage indisponible"}
                      <KitContents id={member.child_assembly_id} />
                    </td>
                    <td role="cell" data-label="Référence" className="font-mono">
                      {member.child_assembly?.reference_code ?? "-"}
                    </td>
                    <td role="cell" data-label="Quantité" className="font-mono">
                      {formatNumber(member.quantity, "0")}
                    </td>
                    <td role="cell" data-label="Coût intégré" className="text-right font-mono font-semibold">
                      {formatCurrency(
                        quantityAmountCents(member.quantity, member.child_assembly?.ds_cents ?? 0)
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}


      {isLoading ? (
        <div
          className="rounded-control border border-border bg-surface px-4 py-6 text-sm text-muted-foreground"
          role="status"
        >
          Chargement du contenu…
        </div>
      ) : error ? (
        <Alert variant="danger">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <span>{error}</span>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              Réessayer
            </Button>
          </div>
        </Alert>
      ) : detail?.items.length ? (
        <div
          className={reading.previewTableFrame}
          role="region"
          aria-label={`Lignes de ${assembly.name}`}
          tabIndex={0}
        >
          <table className={reading.libraryTable} role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Désignation</th>
                <th scope="col" role="columnheader">Type</th>
                <th scope="col" role="columnheader">Unité</th>
                <th scope="col" role="columnheader">Qté</th>
                <th scope="col" role="columnheader">H MO</th>
                <th scope="col" role="columnheader">Coût unitaire</th>
                <th scope="col" role="columnheader">Rôle MO</th>
                <th scope="col" role="columnheader">K FO</th>
                <th scope="col" role="columnheader">K MO</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {[...detail.items]
                .sort((first, second) => first.position - second.position)
                .map((item) => (
                  <tr className={`${reading.libraryRow} ${reading.previewRow}`} key={item.id} role="row">
                    <td role="cell" className="font-medium text-foreground">
                      <AssemblyIllustration className="mr-2 inline-block h-8 w-10" title={item.title} type={item.cost_type} />
                      {item.cost_type === "material" && <ComponentKind />}{" "}
                      <ProductEditLink productId={item.product_id}>{formatLegacyGeneratedText(item.title)}</ProductEditLink>
                      {item.product_id ? (
                        <span className="block text-xs font-normal text-muted-foreground">
                          <ProductEditLink productId={item.product_id}>{item.linked_article?.reference || "Article lié"}</ProductEditLink>
                          {" · "}
                          {item.linked_article && !item.linked_article.has_reference_price ? (
                            <span className="font-medium text-warning">Sans prix de référence</span>
                          ) : (
                            "Prix de référence"
                          )}
                        </span>
                      ) : isArticleToChooseLine(item) ? (
                        <span className="block text-xs font-normal">
                          <span className="font-medium text-warning">Article à choisir</span>
                          {" · Sans prix de référence"}
                        </span>
                      ) : null}
                    </td>
                    <td role="cell" data-label="Type">
                      {formatCostType(item.cost_type)}
                      {item.cost_type !== "labor" && supplyTypes && <span className="block text-xs text-info">{supplyTypes.find((family) => family.id === item.supply_type_id)?.name ?? "Non classé"}</span>}
                    </td>
                    <td role="cell" data-label="Unité">{item.unit?.trim() || "-"}</td>
                    <td role="cell" data-label="Qté" className="font-mono">
                      {formatNumber(item.default_quantity)}
                    </td>
                    <td role="cell" data-label="H MO" className="font-mono">
                      {`${formatNumber(
                        typeof item.h_mo === "number"
                          ? item.h_mo
                          : item.cost_type === "labor"
                            ? item.default_quantity
                            : 0,
                      )} h`}
                    </td>
                    <td role="cell" data-label="Coût unitaire" className="font-mono">
                      {(item.linked_article && !item.linked_article.has_reference_price) || isArticleToChooseLine(item)
                        ? "Sans prix"
                        : formatCurrency(item.unit_cost_ht_cents)}
                    </td>
                    <td role="cell" data-label="Rôle MO">
                      <LaborRate roles={laborRoles} id={item.labor_role_id} />
                    </td>
                    <td role="cell" data-label="K FO" className="font-mono">
                      {formatNumber(item.k_fo, "1")}
                    </td>
                    <td role="cell" data-label="K MO" className="font-mono">
                      {formatNumber(item.k_mo, "1")}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-control border border-dashed border-border-strong bg-surface px-4 py-6 text-sm text-muted-foreground">
          Cet ouvrage ne contient aucune ligne directe.
        </div>
      )}
    </div>
  );
}

export function AssemblyLibraryTable({
  assemblies,
  filters = {},
  onFilter,
  hasQuery,
  busyAssemblyId,
  laborRoles,
  supplyTypes,
  refreshedAssemblies,
  onEdit,
  onReview,
  onRename,
  onDuplicate,
  onDecline,
  onDelete,
  loadAssembly,
}: AssemblyLibraryTableProps) {
  const [comment, setComment] = useState<{ name: string; text: string } | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [detailById, setDetailById] = useState<
    Record<string, EstimateAssemblyDetail>
  >({});
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set());
  const [loadErrorById, setLoadErrorById] = useState<Record<string, string>>(
    {},
  );
  const loadingIdsRef = useRef<Set<string>>(new Set());

  async function loadAssemblyDetail(assemblyId: string) {
    if (loadingIdsRef.current.has(assemblyId)) return;

    loadingIdsRef.current.add(assemblyId);
    setLoadingIds((previous) => new Set(previous).add(assemblyId));
    setLoadErrorById((previous) => {
      const next = { ...previous };
      delete next[assemblyId];
      return next;
    });

    try {
      const detail = await loadAssembly(assemblyId);
      setDetailById((previous) => ({
        ...previous,
        [assemblyId]: detail,
      }));
    } catch (error) {
      setLoadErrorById((previous) => ({
        ...previous,
        [assemblyId]:
          error instanceof Error
            ? error.message
            : "Impossible de charger le contenu de l'ouvrage.",
      }));
    } finally {
      loadingIdsRef.current.delete(assemblyId);
      setLoadingIds((previous) => {
        const next = new Set(previous);
        next.delete(assemblyId);
        return next;
      });
    }
  }

  function toggleAssembly(assembly: EstimateAssemblySummary) {
    const shouldExpand = !expandedIds.has(assembly.id);
    const detail =
      refreshedAssemblies?.[assembly.id] ?? detailById[assembly.id];

    setExpandedIds((previous) => {
      const next = new Set(previous);
      if (shouldExpand) next.add(assembly.id);
      else next.delete(assembly.id);
      return next;
    });

    if (shouldExpand && !detail) {
      void loadAssemblyDetail(assembly.id);
    }
  }

  return (
    <div
      className={cn(reading.libraryViewport, reading.assemblyViewport)}
      role="region"
      aria-label="Bibliothèque d'ouvrages"
      tabIndex={0}
    >
      <table className={reading.libraryTable} role="table">
        <thead role="rowgroup">
          <tr role="row">
            {(Object.keys(columns) as (keyof typeof columns)[]).map(column =>
              <th key={column} scope="col" role="columnheader">
                {onFilter ? <AssemblyColumnFilter column={column} filters={filters} onFilter={onFilter} /> : columns[column]}
              </th>)}
            <th scope="col" role="columnheader">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {assemblies.length === 0 ? (
            <EmptyTableRow
              colSpan={11}
              icon={<BoxesIcon />}
              title={hasQuery ? "Aucun ouvrage correspondant" : <UiText value="Aucun ouvrage disponible" />}
              description={hasQuery ? "Modifiez la recherche ou retirez un filtre." :
                <UiText value="Créez un ouvrage pour réutiliser un groupe de lignes dans vos chiffrages." />}
            />
          ) : (
            assemblies.map((assembly) => {
              const review = assembly.review;
              const checks = review ? [review.composition, review.prices, review.time].filter(Boolean).length : 0;
              const description = formatLegacyGeneratedText(assembly.description?.trim() || "");
              const isBusy = busyAssemblyId !== null;
              const edit = () => onEdit(assembly);
              const code = assembly.referenceCode?.trim();
              const isExpanded = expandedIds.has(assembly.id);
              const detail =
                refreshedAssemblies?.[assembly.id] ?? detailById[assembly.id];
              const isLoadingDetail = loadingIds.has(assembly.id);
              const loadError = loadErrorById[assembly.id];
              const previewId = "assembly-preview-" + assembly.id;
              return (
                <Fragment key={assembly.id}>
                  <tr className={reading.libraryRow} role="row">
                    <td role="cell">
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => toggleAssembly(assembly)}
                          aria-controls={previewId}
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? "Masquer le contenu de " + assembly.name
                              : "Afficher le contenu de " + assembly.name
                          }
                        >
                          <ChevronRightIcon
                            aria-hidden="true"
                            className={cn(
                              "transition-transform motion-reduce:transition-none",
                              isExpanded && "rotate-90"
                            )}
                          />
                        </Button>
                        <EditCellButton disabled={isBusy} onClick={edit} className="font-semibold text-foreground">
                          {assembly.name}
                        </EditCellButton>
                      </div>
                    </td>
                    <td role="cell" data-label="Code" className="font-mono text-xs">
                      {code ? (
                        <EditCellButton disabled={isBusy} onClick={edit} className="line-clamp-2 font-mono text-xs">
                          {code}
                        </EditCellButton>
                      ) : "-"}
                    </td>
                    <td role="cell" data-label="Statut">
                      {review && <Badge variant={review.state === "validated" ? "success" : review.state === "review" ? "warning" : "neutral"} size="sm" dot>
                        {reviewLabels[review.state]}
                      </Badge>}
                    </td>
                    <td role="cell" data-label="Fiabilité">
                      {review && (awaitingReview(review) && onReview ?
                        <Button type="button" variant="link" size="xs" className="px-0" onClick={() => onReview(assembly)}
                          aria-label={"Fiabilité de " + assembly.name}>
                          {checks}/3 · Vérifier
                        </Button> : review.state === "legacy" ? "—" : checks + "/3")}
                      {awaitingReview(review) && !!review?.issues.length &&
                        <p className="text-xs text-warning" title={review.issues.join("\n")}>
                          {review.issues.length} {review.issues.length === 1 ? "alerte" : "alertes"}
                        </p>}
                    </td>
                    <td role="cell" data-label="Note">
                      <div className="flex items-center gap-1 whitespace-nowrap tabular-nums">
                        {review?.score != null ? review.score + "/10" : "—"}
                        {review?.note && <Tooltip>
                          <TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label={"Commentaire interne de " + assembly.name}
                            onClick={() => setComment({ name: assembly.name, text: review.note })} />}>
                            <MessageSquareTextIcon aria-hidden="true" className="size-4 text-info" />
                          </TooltipTrigger>
                          <TooltipContent><span className="line-clamp-6 whitespace-pre-wrap break-words">{review.note}</span></TooltipContent>
                        </Tooltip>}
                      </div>
                    </td>
                    <td role="cell" data-label="Unité">{assembly.unit?.trim() || "-"}</td>
                    <td role="cell" data-label="Coût direct" className="tabular-nums whitespace-nowrap">
                      {formatDirectCost(assembly)}
                      {awaitingReview(assembly.review) && !!assembly.review?.issues.length && <p className="text-xs text-warning">À compléter</p>}
                    </td>
                    <td role="cell" data-label="Contenu">
                      {formatContentCount(assembly.itemCount, assembly.memberCount ?? 0)}
                      {assembly.itemsWithoutReferencePrice ? (
                        <Badge variant="warning" size="sm" className="ml-2">
                          {formatLinesWithoutReferencePrice(assembly.itemsWithoutReferencePrice)}
                        </Badge>
                      ) : null}
                    </td>
                    <td role="cell" data-label="Description" className="text-foreground-secondary">
                      <span className="line-clamp-1 max-w-44 text-xs" title={description}>{description || "—"}</span>
                    </td>
                    <td role="cell" data-label="Créé le" className="whitespace-nowrap">{formatDate(assembly.createdAt)}</td>
                    <td role="cell">
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          disabled={isBusy}
                          render={
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Actions pour ${assembly.name}`}
                            />
                          }
                        >
                          <EllipsisIcon aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-64">
                          <DropdownMenuItem onSelect={edit}>
                            <PencilIcon aria-hidden="true" />
                            Éditer
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onRename(assembly)}>
                            <TypeIcon aria-hidden="true" />
                            Renommer
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onDuplicate(assembly)}>
                            <CopyIcon aria-hidden="true" />
                            Dupliquer
                          </DropdownMenuItem>
                          {onDecline ? (
                            <DropdownMenuItem onSelect={() => onDecline(assembly)}>
                              <LayersIcon aria-hidden="true" />
                              Décliner sur d’autres dimensions
                            </DropdownMenuItem>
                          ) : null}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onSelect={() => onDelete(assembly)}>
                            <Trash2Icon aria-hidden="true" />
                            Supprimer
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                  {isExpanded ? (
                    <tr id={previewId} className={reading.libraryExpanded} role="row">
                      <td colSpan={11} role="cell">
                        {description && <p className="mb-4 max-w-prose whitespace-pre-wrap text-sm text-muted-foreground">{description}</p>}
                        <AssemblyContentPreview
                          assembly={assembly}
                          laborRoles={laborRoles}
                          supplyTypes={supplyTypes}
                          detail={detail}
                          isLoading={isLoadingDetail}
                          error={loadError}
                          onRetry={() => void loadAssemblyDetail(assembly.id)}
                        />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>
      {comment && <Dialog open onOpenChange={open => { if (!open) setComment(null); }}>
        <DialogContent>
          <DialogTitle>Commentaire interne</DialogTitle>
          <DialogDescription>{comment.name}</DialogDescription>
          <p className="max-h-[60dvh] overflow-auto whitespace-pre-wrap break-words text-sm">{comment.text}</p>
          <Button variant="outline" onClick={() => setComment(null)}>Fermer</Button>
        </DialogContent>
      </Dialog>}
    </div>
  );
}
