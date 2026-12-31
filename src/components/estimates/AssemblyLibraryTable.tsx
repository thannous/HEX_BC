"use client";

import { Fragment, useRef, useState, type ReactNode } from "react";
import {
  BoxesIcon,
  ChevronRightIcon,
  CopyIcon,
  LayersIcon,
  MessageSquareTextIcon,
  PencilIcon,
  Trash2Icon,
  TypeIcon,
} from "lucide-react";

import { EditCellButton } from "@/components/data-table/EditCellButton";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { ProductEditLink } from "@/components/products/ProductEditLink";
import { UiText } from "@/components/i18n/ui-copy";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { formatDay } from "@/lib/format/fr";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { displayUnit } from "@/lib/units/display";
import { cn } from "@/lib/utils";
import type {
  EstimateAssemblyDetail,
  EstimateAssemblyLaborRole,
  EstimateAssemblySummary,
  EstimateAssemblySupplyType,
} from "@/lib/estimates/assemblies-client";
import { AssemblyIllustration } from "./AssemblyIllustration";
import { isArticleToChooseLine } from "@/lib/estimates/assembly-article-link";
import { formatAssemblyTargetPrice } from "@/lib/estimates/assembly-target-price";
import { formatEUR, quantityAmountCents } from "@/lib/money";
import { ComponentKind, KitContents, LaborRate } from "./AssemblyKitContents";
import { awaitingReview, reviewLabels } from "@/lib/estimates/assembly-review";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AssemblyColumnFilter, columns, FOLDED_COLUMNS, type ColumnFilters } from "./AssemblyColumnFilter";
import { AssemblyCostGapNotice } from "./AssemblyCostGapNotice";
import { assemblyCostGap } from "@/lib/estimates/assembly-metrics";

/** The description reads in the opened row; its filter stands under the page's « Filtres », with those of the columns that fold. */
const tableColumns = (Object.keys(columns) as (keyof typeof columns)[]).filter(column => column !== "description");
/** Under a finger, a link in a cell takes the whole cell (which must be `relative`), the row keeping its height. */
const CELL_TARGET = "static pointer-coarse:after:absolute pointer-coarse:after:inset-0";
const foldBelow = (column: keyof typeof columns) => FOLDED_COLUMNS.some(folded => folded === column) ? "60" : undefined;

type AssemblyLibraryTableProps = {
  canConsult?: boolean;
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

function formatNumber(value: number | null | undefined, fallback = "-") {
  if (value === null || value === undefined) return fallback;
  return new Intl.NumberFormat("fr-FR", {
    maximumFractionDigits: 2,
  }).format(value);
}
function formatCurrency(cents: number | null | undefined) {
  return formatEUR(cents ?? 0);
}

function previewLaborHours(detail: EstimateAssemblyDetail) {
  const lines = detail.items.reduce((hours, item) => hours + Math.max(item.h_mo, 0), 0);
  return (detail.members ?? []).reduce((hours, { quantity, child_assembly }) =>
    hours + Math.max(quantity, 0) * (child_assembly?.avg_time_hours ?? 0), lines);
}

function formatCostType(value: EstimateAssemblyDetail["items"][number]["cost_type"]) {
  switch (value) {
    case "labor":
      return "Main-d'œuvre";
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
  return lineCount ? formatLineCount(lineCount) + " - " + members : members;
}

/** The ouvrage's direct cost for one unit, « 47,14 € / ml ». */
function formatDirectCost(assembly: EstimateAssemblySummary) {
  if (assembly.directCostCents === undefined) return "-";
  const unit = assembly.unit?.trim();
  return unit ? `${formatCurrency(assembly.directCostCents)} / ${displayUnit(unit)}` : formatCurrency(assembly.directCostCents);
}

function formatLinesWithoutReferencePrice(count: number) {
  return `${count} sans prix`;
}

function formatLegacyGeneratedText(value: string) {
  return value
    .replace(
      /^Ouvrage compose genere depuis /,
      "Ouvrage composé généré depuis ",
    )
    .replace(/^Main d'oeuvre - /, "Main-d'œuvre - ")
    .replace(/^Materiel de pose - /, "Matériel de pose - ");
}

type AssemblyContentPreviewProps = {
  assembly: EstimateAssemblySummary;
  detail: EstimateAssemblyDetail | undefined;
  description: string;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes?: EstimateAssemblySupplyType[];
  isLoading: boolean;
  error: string | undefined;
  onRetry: () => void;
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="typo-meta">{label}</dt>
      <dd className="typo-data font-medium text-foreground">{children}</dd>
    </div>
  );
}

function AssemblyContentPreview({
  assembly,
  laborRoles,
  supplyTypes,
  detail,
  description,
  isLoading,
  error,
  onRetry,
}: AssemblyContentPreviewProps) {
  const review = assembly.review;
  return (
    <div className="grid min-w-0 gap-4">
      {description ? <p className="max-w-prose text-sm whitespace-pre-wrap text-muted-foreground">{description}</p> : null}
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <Fact label="Référence">{detail?.referenceCode ?? assembly.referenceCode ?? assembly.id.slice(0, 8)}</Fact>
        <Fact label="Coût direct">{formatCurrency(detail?.directCostCents ?? assembly.directCostCents)}</Fact>
        <Fact label="Temps MO total">
          {formatNumber(detail ? previewLaborHours(detail) : assembly.averageTimeHours, "0")} h
        </Fact>
        <Fact label="Prix cible">{formatAssemblyTargetPrice(detail?.targetPriceCents ?? assembly.targetPriceCents)}</Fact>
        <Fact label="Note interne">{review?.score != null ? review.score + "/10" : "-"}</Fact>
        <Fact label="Créé le">{formatDay(assembly.createdAt)}</Fact>
      </dl>
      {review?.note ? (
        <p className="max-w-prose text-sm whitespace-pre-wrap">
          <span className="text-muted-foreground">Commentaire interne - </span>{review.note}
        </p>
      ) : null}

      {detail ? <AssemblyCostGapNotice assembly={detail} /> : null}

      {!isLoading && !error && detail?.members?.length ? (
        <RegisterTableScroll label={`Sous-ouvrages de ${assembly.name}`}>
          <table className="register-table" data-register="atelier">
            <thead>
              <tr>
                <th scope="col">Sous-ouvrage</th>
                <th scope="col">Référence</th>
                <th scope="col" data-figure>Quantité</th>
                <th scope="col" data-figure>Coût intégré</th>
              </tr>
            </thead>
            <tbody>
              {[...detail.members]
                .sort((first, second) => first.position - second.position)
                .map((member) => (
                  <tr key={member.id}>
                    <td className="min-w-64 py-1 font-medium whitespace-normal text-foreground">
                      <ComponentKind kit /> {member.child_assembly?.name ?? "Ouvrage indisponible"}
                      <KitContents id={member.child_assembly_id} laborRoles={laborRoles} />
                    </td>
                    <td className="font-mono">{member.child_assembly?.reference_code ?? "-"}</td>
                    <td data-figure>{formatNumber(member.quantity, "0")}</td>
                    <td data-figure>
                      {formatCurrency(
                        quantityAmountCents(member.quantity, member.child_assembly?.ds_cents ?? 0)
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </RegisterTableScroll>
      ) : null}

      {isLoading ? (
        <LoadingState label="Chargement du contenu…" className="justify-start py-2" />
      ) : error ? (
        <Alert variant="danger" action={<Button variant="outline" size="sm" onClick={onRetry}>Réessayer</Button>}>
          {error}
        </Alert>
      ) : detail?.items.length ? (
        <RegisterTableScroll label={`Lignes de ${assembly.name}`}>
          <table className="register-table" data-register="atelier">
            <thead>
              <tr>
                <th scope="col">Désignation</th>
                <th scope="col">Type</th>
                <th scope="col">Unité</th>
                <th scope="col" data-figure>Qté</th>
                <th scope="col" data-figure>H MO</th>
                <th scope="col" data-figure>Coût unitaire</th>
                <th scope="col">Rôle MO</th>
                <th scope="col" data-figure>K FO</th>
                <th scope="col" data-figure>K MO</th>
              </tr>
            </thead>
            <tbody>
              {[...detail.items]
                .sort((first, second) => first.position - second.position)
                .map((item) => (
                  <tr key={item.id}>
                    <td className="min-w-64 py-1 font-medium whitespace-normal text-foreground">
                      <AssemblyIllustration className="mr-2 inline-block h-8 w-10" title={item.title} type={item.cost_type} />
                      {item.cost_type === "material" && <ComponentKind />}{" "}
                      <ProductEditLink productId={item.product_id}>{formatLegacyGeneratedText(item.title)}</ProductEditLink>
                      {item.product_id ? (
                        <span className="block text-xs font-normal text-muted-foreground">
                          <ProductEditLink productId={item.product_id}>{item.linked_article?.reference || "Article lié"}</ProductEditLink>
                          {" - "}
                          {item.linked_article && !item.linked_article.has_reference_price ? (
                            <span className="font-medium text-warning">Sans prix de référence</span>
                          ) : (
                            "Prix de référence"
                          )}
                        </span>
                      ) : isArticleToChooseLine(item) ? (
                        <span className="block text-xs font-normal">
                          <span className="font-medium text-warning">Article à choisir</span>
                          {" - Sans prix de référence"}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      {formatCostType(item.cost_type)}
                      {item.cost_type !== "labor" && supplyTypes && <span className="block text-xs text-info">{supplyTypes.find((family) => family.id === item.supply_type_id)?.name ?? "Non classé"}</span>}
                    </td>
                    <td>{displayUnit(item.unit?.trim()) || "-"}</td>
                    <td data-figure>
                      {formatNumber(item.default_quantity)}
                    </td>
                    <td data-figure>
                      {`${formatNumber(
                        typeof item.h_mo === "number"
                          ? item.h_mo
                          : item.cost_type === "labor"
                            ? item.default_quantity
                            : 0,
                      )} h`}
                    </td>
                    <td data-figure>
                      {(item.linked_article && !item.linked_article.has_reference_price) || isArticleToChooseLine(item)
                        ? "Sans prix"
                        : formatCurrency(item.unit_cost_ht_cents)}
                    </td>
                    <td>
                      <LaborRate roles={laborRoles} id={item.labor_role_id} />
                    </td>
                    <td data-figure>
                      {formatNumber(item.k_fo, "1")}
                    </td>
                    <td data-figure>
                      {formatNumber(item.k_mo, "1")}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </RegisterTableScroll>
      ) : (
        <p className="text-sm text-muted-foreground">Cet ouvrage ne contient aucune ligne directe.</p>
      )}
    </div>
  );
}

export function AssemblyLibraryTable({
  canConsult,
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
        [assemblyId]: userErrorMessage(error, "Impossible de charger le contenu de l'ouvrage."),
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
    <div className="register-table-frame">
      <RegisterTableScroll label="Bibliothèque d'ouvrages" className="[--register-sticky-start:16rem]">
        <table className="register-table" data-rows="airy">
          <thead>
            <tr>
              {tableColumns.map(column =>
                <th key={column} scope="col" data-figure={column === "min" ? "" : undefined}
                  data-sticky={column === "name" ? "start" : undefined} data-fold-below={foldBelow(column)}>
                  {onFilter ? <AssemblyColumnFilter column={column} filters={filters} onFilter={onFilter} /> : columns[column]}
                </th>)}
              <th scope="col" data-sticky="end">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {assemblies.length === 0 ? (
              <EmptyTableRow
                colSpan={tableColumns.length + 1}
                icon={<BoxesIcon />}
                title={hasQuery ? "Aucun ouvrage correspondant" : <UiText value="Aucun ouvrage disponible" />}
                description={hasQuery ? "Modifiez la recherche ou retirez un filtre." : undefined}
              />
            ) : (
              assemblies.map((assembly) => {
                const review = assembly.review;
                const checks = review ? [review.composition, review.prices, review.time].filter(Boolean).length : 0;
                const isBusy = busyAssemblyId !== null;
                const edit = () => onEdit(assembly);
                const code = assembly.referenceCode?.trim();
                const isExpanded = expandedIds.has(assembly.id);
                const detail =
                  refreshedAssemblies?.[assembly.id] ?? detailById[assembly.id];
                const isLoadingDetail = loadingIds.has(assembly.id);
                const loadError = loadErrorById[assembly.id];
                const previewId = "assembly-preview-" + assembly.id;
                const lineCost = assemblyCostGap(assembly);
                return (
                  <Fragment key={assembly.id}>
                    <tr>
                      <td data-sticky="start" className="w-full max-w-0 min-w-64">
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
                          {/* Two lines: the size at the end of the name (« DN15 ») tells the kits of a family apart. */}
                          <EditCellButton disabled={isBusy} onClick={edit} className="line-clamp-2 h-auto font-medium text-foreground">
                            {assembly.name}
                          </EditCellButton>
                        </div>
                      </td>
                      <td className="relative">
                        {code ? (
                          <EditCellButton disabled={isBusy} onClick={edit} className={cn("max-w-36 truncate font-mono text-xs whitespace-nowrap", CELL_TARGET)}>
                            {code}
                          </EditCellButton>
                        ) : "-"}
                      </td>
                      <td>
                        {review && <Badge variant={review.state === "validated" ? "success" : review.state === "review" ? "warning" : "neutral"} size="sm">
                          {reviewLabels[review.state]}
                        </Badge>}
                      </td>
                      <td className="relative">
                        {review && (awaitingReview(review) && onReview ?
                          <Button type="button" variant="link" size="xs" className={cn("px-0", CELL_TARGET)} aria-haspopup="dialog" onClick={() => onReview(assembly)}
                            aria-label={"Fiabilité de " + assembly.name}>
                            {checks}/3 - Vérifier
                          </Button> : review.state === "legacy" ? "-" : checks + "/3")}
                      </td>
                      <td data-fold-below={foldBelow("score")}>
                        <div className="flex items-center gap-1 tabular-nums">
                          {review?.score != null ? review.score + "/10" : "-"}
                          {review?.note && <Tooltip>
                            <TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label={"Commentaire interne de " + assembly.name}
                              onClick={() => setComment({ name: assembly.name, text: review.note })} />}>
                              <MessageSquareTextIcon aria-hidden="true" className="size-4 text-info" />
                            </TooltipTrigger>
                            <TooltipContent><span className="line-clamp-6 whitespace-pre-wrap break-words">{review.note}</span></TooltipContent>
                          </Tooltip>}
                        </div>
                      </td>
                      <td data-fold-below={foldBelow("unit")}>{displayUnit(assembly.unit?.trim()) || "-"}</td>
                      <td data-figure>
                        {formatDirectCost(assembly)}
                        {lineCost !== null && <p className="text-warning">Lignes : {formatCurrency(lineCost)}</p>}
                        {awaitingReview(review) && !!review?.issues.length && <p className="text-warning">À compléter</p>}
                      </td>
                      <td>
                        {formatContentCount(assembly.itemCount, assembly.memberCount ?? 0)}
                        {assembly.itemsWithoutReferencePrice ? (
                          <span className="block text-xs text-warning">
                            {formatLinesWithoutReferencePrice(assembly.itemsWithoutReferencePrice)}
                          </span>
                        ) : null}
                      </td>
                      <td data-fold-below={foldBelow("from")} className="tabular-nums">{formatDay(assembly.createdAt)}</td>
                      <td data-sticky="end" className="text-end">
                        <RowActionsMenu
                          name={assembly.name}
                          disabled={isBusy}
                          actions={[
                            { label: "Éditer", icon: <PencilIcon />, onSelect: edit },
                            canConsult && { label: "Consulter les fournisseurs", icon: <LayersIcon />, href: "/dashboard/products/consultations?ouvrage=" + assembly.id },
                            { label: "Renommer", icon: <TypeIcon />, onSelect: () => onRename(assembly) },
                            { label: "Dupliquer", icon: <CopyIcon />, onSelect: () => onDuplicate(assembly) },
                            onDecline && {
                              label: "Décliner sur d'autres dimensions", icon: <LayersIcon />, onSelect: () => onDecline(assembly),
                            },
                            { label: "Supprimer", icon: <Trash2Icon />, destructive: true, onSelect: () => onDelete(assembly) },
                          ]}
                        />
                      </td>
                    </tr>
                    {isExpanded ? (
                      <tr id={previewId}>
                        <td colSpan={tableColumns.length + 1} className="bg-surface py-4 whitespace-normal">
                          <AssemblyContentPreview
                            assembly={assembly}
                            description={formatLegacyGeneratedText(assembly.description?.trim() || "")}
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
      </RegisterTableScroll>
      {comment && <Dialog open onOpenChange={open => { if (!open) setComment(null); }}>
        <DialogContent size="md">
          <DialogTitle>Commentaire interne</DialogTitle>
          <DialogDescription>{comment.name}</DialogDescription>
          <p className="max-h-[60dvh] overflow-auto whitespace-pre-wrap break-words text-sm">{comment.text}</p>
          <Button variant="outline" onClick={() => setComment(null)}>Fermer</Button>
        </DialogContent>
      </Dialog>}
    </div>
  );
}
