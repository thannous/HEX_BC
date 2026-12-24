"use client";

import { searchArticleSheet, articleSheetCandidate } from "../article-sheet-search";
import type { EstimateTenantRole } from "@/lib/estimates/write-role";
import { editorHasPendingChanges, editorIsWritable } from "./editor-write-state";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import { formatDecimalInput, parseQuantity } from "@/lib/numeric-input/parsers";
import type { PublishedColumns } from "./grid-column-context";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { readEstimateLineTakeoffPlan } from "@/app/dashboard/_actions/estimate-takeoff";
import { estimateLineTakeoffItemIds } from "@/lib/takeoff/page-contributions";
import { settingsAnchor } from "@/lib/estimates/settings-anchor";
import { quoteLineDetail, type ReadyEstimateEditor } from "./quote-line-detail";
import { computeEstimateItemNumbering } from "@/lib/estimates/numbering";
import { OFFER_LIMITS_MAX_LENGTH, splitBasis } from "@/lib/estimates/offer-basis";
import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import { isPendingCreateEstimateItem } from "@/lib/estimates/editor-items";
import type { GridSelection } from "./estimate-line-focus-context";
import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import { fetchSupplierComparisons } from "./supplier-comparison-client";
import { quoteSupplierComparison } from "./quote-supplier-comparison";
import type { ComparableLineRef, GridOfferCache } from "./selected-grid-offer";
import { computeEstimateLineMargin } from "@/lib/estimates/line-margin";
import { estimateLinesInOrder, presentClientSendBlockerFlags, sendBlockerForcingLabel, sendControlLineIds } from "@/lib/estimates/send-blockers";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import { fetchEstimateSendGating } from "@/lib/estimates/version-lifecycle-client";
import { modalDialogOpen, OPEN_MODAL_SELECTOR } from "@/lib/modal-dialog";
import { z } from "zod";
import { describeVerticalProof, verticalLineProof } from "@/lib/takeoff/vertical-line-source";
import { fetchEstimateVersionEvents } from "@/lib/estimates/version-events-client";
import { fetchAllTakeoffDpgfQuantities, listTakeoffJobs } from "@/lib/takeoff/client";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { isRecord } from "@/lib/value-guards";
import { resolveEstimateArticleSheetUnit, readEstimateV3LineMargin, readEstimateV3SummaryMargin } from "@/lib/estimates/v3-editor";
import { formatCurrency } from "@/lib/money";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import type { ExclusionsProposal, ProposalSession, PasteSession, PasteProposal } from "./proposal-context";

import { StructureProposalDialog, type StructureProposal } from "./StructureProposalDialog";
import { sectionDestinationAllowed, sectionPlacement } from "@/lib/estimates/structure-proposal";

type Props = {
  canReadSendControl?: boolean;
  comparableLine?: ComparableLineRef;
  onlySendControl?: boolean;
  pasteProposal?: { current: PasteProposal | null };
  role?: EstimateTenantRole | null;
  proposeExclusions?(proposal: ExclusionsProposal): void;
  meta: ReadyEstimateEditor;
  versionId: string;
  gridSelection: { current: GridSelection | null };
  gridColumns: { current: PublishedColumns };
  offerCache?: { current: GridOfferCache };
  showLine(id: string): boolean;
};

const empty = z.strictObject({});
const line = z.strictObject({ ligne: z.uuid().optional() });
const settings = { marge: "margin", remise: "discount", tva: "tax", arrondi: "rounding" } as const;

function list(rows: object[], summary: object = {}, total = rows.length) {
  const lignes = rows.slice(0, 8);
  while (JSON.stringify({ ...summary, lignes, autres: total - lignes.length }).length > 1500) lignes.pop();
  return { ...summary, lignes, autres: total - lignes.length };
}

function editing() {
  if (modalDialogOpen()) return true;
  const field = document.activeElement;
  if (field instanceof HTMLInputElement) {
    return !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(field.type);
  }
  return Boolean(field?.closest('textarea, select, [contenteditable]:not([contenteditable=false])'));
}

const awaitingSave = { erreur: "Attendez l’enregistrement des modifications du devis." };

function untilAbort<T>(request: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException("Consultation interrompue.", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    request.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

const writable = ({ meta, role }: Props) => editorIsWritable(meta, role);

async function searchWhileIdle(versionId: string, title: string, signal: AbortSignal,
  lookup: { current: AbortController | null }) {
  const controller = new AbortController();
  lookup.current = controller;
  const combined = AbortSignal.any([controller.signal, signal]);
  const checkFocus = () => { if (editing()) controller.abort(); };
  const observer = new MutationObserver(records => {
    if (modalDialogOpen() || records.some(record => {
      if (record.type === "childList") return Array.from(record.addedNodes).some(node =>
        node instanceof Element && (node.matches(OPEN_MODAL_SELECTOR) || modalDialogOpen(node)));
      const target = record.target;
      if (!(target instanceof Element)) return false;
      // A popup can open and close within a single observer delivery.
      if (record.attributeName === "aria-modal") return record.oldValue === "true";
      if (record.attributeName === "hidden") return record.oldValue === null && target.matches('[aria-modal="true"]');
      if (record.attributeName === "open") return target.matches("dialog") && record.oldValue !== null;
      return record.attributeName === "data-open" && record.oldValue !== null &&
        target.matches("[data-slot='dialog-content']:not([data-modal='false']), [data-slot='alert-dialog-content']");
    })) controller.abort();
  });
  document.addEventListener("focusin", checkFocus, true);
  observer.observe(document.documentElement, { subtree: true, childList: true, attributeOldValue: true,
    attributeFilter: ["open", "data-open", "aria-modal", "hidden"] });
  try {
    return await untilAbort(searchArticleSheet(versionId, title, combined), combined);
  } finally {
    observer.disconnect();
    document.removeEventListener("focusin", checkFocus, true);
    if (lookup.current === controller) lookup.current = null;
  }
}

function build(openStructure: (value: StructureProposal) => void, lookup: { current: AbortController | null }, active: { current: ProposalSession | null }, versionId: string, isAdmin: boolean, editable: boolean, read: () => Props, navigate: (href: string) => void) {
  let busy = false;
  function reserve(destinationValid = () => true) {
    const controller = new AbortController();
    const token = read().meta.getVersionToken();
    if (!token) throw new Error("Version indisponible.");
    let sending = false;
    const session: PasteSession = {
      token,
      signal: controller.signal,
      valid: () => !controller.signal.aborted && writable(read()) && read().versionId === versionId && destinationValid() && token === read().meta.getVersionToken(),
      beforeSend: queuedToken => {
        if (queuedToken !== token || !session.valid()) throw new Error("Proposition annulée ou périmée.");
        sending = true;
      },
      settled: () => {
        sending = false;
        if (controller.signal.aborted && active.current === session) active.current = null;
      },
      finish: () => {
        if (!sending && active.current === session) active.current = null;
        controller.abort();
      },
    };
    active.current = session;
    return session;
  }
  function tool<S extends z.ZodObject>(name: string, description: string, schema: S, readOnly: boolean,
    run: (input: z.output<S>, signal: AbortSignal, props: Props) => object | Promise<object>, proposal = false): WebMcpTool {
    const current = () => window.location.pathname === `/dashboard/estimates/${versionId}/edit`;
    return { name, description, inputSchema: z.toJSONSchema(schema),
      annotations: { untrustedContentHint: true, ...(readOnly && { readOnlyHint: true }) },
      async execute(input, { signal }) {
        if (signal.aborted || !current()) return { erreur: "Le devis demandé n’est plus affiché." };
        if (busy || (proposal && active.current)) return { erreur: "Une consultation est en cours." };
        const parsed = schema.safeParse(input);
        if (!parsed.success) return { erreur: "Paramètres invalides." };
        if (!readOnly && editing()) return { erreur: "Terminez la saisie ou fermez le dialogue." };
        busy = true;
        try {
          if (proposal) {
            const token = read().meta.getVersionToken();
            await Promise.resolve();
            if (signal.aborted || !current() || !token || token !== read().meta.getVersionToken() || !ready()) {
              return { erreur: "Préparation interrompue. Vérifiez le devis affiché." };
            }
          }
          const outcome = run(parsed.data, signal, read());
          const result = outcome instanceof Promise ? await outcome : outcome;
          if (signal.aborted || !current()) return { erreur: "Consultation interrompue." };
          if (JSON.stringify(result).length > 1500) return { erreur: "Le résultat dépasse la limite de lecture." };
          return result;
        } catch {
          if (proposal) active.current?.finish();
          return { erreur: "Consultation impossible." };
        } finally {
          busy = false;
        }
      },
    };
  }
  const lines = () => read().meta.editorTableProps.items.filter(item => item.item_type === "line");
  const missing = { erreur: "Ligne inconnue." };
  type Line = ReturnType<typeof lines>[number];
  function lineTool(name: string, description: string, readOnly: boolean,
    run: (item: Line, signal: AbortSignal, stillSelected: () => boolean) => object | Promise<object>) {
    return tool(name, description + " Sans ligne, utilise la ligne sélectionnée.", line, readOnly, async ({ ligne }, signal) => {
      const selection = read().gridSelection.current?.selected;
      const id = ligne ?? selection?.id;
      if (!id) return { erreur: "Sélectionnez une seule ligne dans le devis ou passez ligne." };
      const item = lines().find(row => row.id === id);
      if (!item) return missing;
      const identity = { ligne: item.id, libelle: item.title.slice(0, 80) };
      const stillSelected = () => ligne !== undefined || read().gridSelection.current?.selected === selection;
      let result: object;
      try {
        result = await run(item, signal, stillSelected);
      } catch {
        result = { erreur: "Consultation impossible." };
      }
      return stillSelected() ? { ...identity, ...result } : { ...identity, erreur: "La sélection a changé. Relisez la ligne sélectionnée." };
    });
  }
  const money = (value: number | null | undefined) => value == null ? null : formatCurrency(value, read().meta.summaryBarProps.currency);
  const text = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).trim().min(1).regex(/^[^=+@-]/u);
  function ready() {
    const { meta } = read();
    return writable(read()) && Boolean(meta.getVersionToken()) && !editorHasPendingChanges(meta) && !editing();
  }
  return [
    ...(editable ? [
      tool("preparer_structure_devis", "Préparer un à huit titres de sections à ajouter sous une même destination.", z.strictObject({
        section: z.uuid().nullable(),
        titres: z.array(text(200)).min(1).max(8),
      }), false, ({ section, titres }, signal) => {
        const table = read().meta.editorTableProps;
        if (!ready() || !table.appendSections) return awaitingSave;
        const validParent = () => sectionDestinationAllowed(read().meta.editorTableProps.items, section);
        let placement;
        try { placement = sectionPlacement(table.items, section, table.maxSectionDepth); }
        catch (error) { return { erreur: userErrorMessage(error, "Destination invalide.") }; }
        const session = reserve(validParent);
        signal.addEventListener("abort", session.finish, { once: true, signal: session.signal });
        openStructure({ id: crypto.randomUUID(), section, titres, placement, session });
        return { nombre: titres.length, indication: "Aperçu ouvert. Le chiffreur doit valider la création." };
      }, true),
      tool("preparer_lignes_brouillon", "Préparer de 1 à 8 lignes dans l’aperçu du collage, dans une seule section.", z.strictObject({
        section: z.uuid().nullable(), lignes: z.array(z.strictObject({
          designation: text(200), quantite: z.number().min(0).max(1000000).multipleOf(0.001).refine(value => parseQuantity(formatDecimalInput(value)) === value), unite: text(32).refine(value => Boolean(normalizeMeasurementUnit(value).unitCode)),
        })).min(1).max(8),
      }), false, ({ section, lignes }) => {
        const open = read().pasteProposal?.current;
        if (!open || !ready()) return awaitingSave;
        if (section && !read().meta.editorTableProps.items.some(row => row.id === section && row.item_type === "section")) return { erreur: "Section inconnue." };
        open({ headers: ["Désignation", "Quantité", "Unité"], columnCount: 3,
          rows: lignes.map(row => [row.designation, formatDecimalInput(row.quantite), row.unite]) }, section, reserve());
        return { nombre: lignes.length, indication: "Aperçu ouvert. Les lignes seront insérées après validation du chiffreur." };
      }, true),
      tool("preparer_exclusions", "Proposer un ajout aux précisions et exclusions de l’offre (5 000 caractères au total).",
        z.strictObject({ texte: text(OFFER_LIMITS_MAX_LENGTH) }), false, ({ texte }) => {
          const { meta, proposeExclusions } = read();
          const drawer = meta.drawerProps;
          if (!ready() || !proposeExclusions || drawer.isOpen || drawer.isSaveBlocked || (drawer.v3Settings && !drawer.v3Settings.draft)) return awaitingSave;
          const previous = (drawer.v3Settings?.draft ?? drawer.settings).exclusions;
          if (splitBasis([previous, texte].filter(Boolean).join("\n")).limits.length > OFFER_LIMITS_MAX_LENGTH) return { erreur: "Les précisions dépasseraient 5 000 caractères." };
          proposeExclusions({ text: texte, session: reserve() });
          meta.summaryBarProps.onOpenSettings("exclusions");
          return { indication: "Texte proposé dans les réglages. Le chiffreur doit cliquer sur Ajouter aux précisions pour le conserver." };
        }, true),
    ] : []),
    ...(editable ? [lineTool("proposer_articles_catalogue", "Consulter les articles et offres pour une ligne sans prix. Le chiffreur choisit dans la grille.", false, async (item, signal) => {
      if (active.current) return { erreur: "Une proposition est en cours." };
      const token = read().meta.getVersionToken();
      if (!token || !ready()) return awaitingSave;
      if (!read().meta.editorTableProps.qualityFlagsByItemId[item.id]?.includes("missing_price")) {
        return { erreur: "Choisissez une ligne sans prix." };
      }
      const suggestions = await searchWhileIdle(versionId, item.title, signal, lookup);
      if (!ready() || token !== read().meta.getVersionToken()) return { erreur: "Le devis a changé." };
      const { suggestionRefusal } = resolveEstimateArticleSheetUnit(Boolean(read().meta.v3Grid), item, undefined);
      const candidates = suggestions.map(suggestion => {
        const candidate = articleSheetCandidate(suggestion);
        return { ...candidate, refus: suggestionRefusal?.(suggestion) ?? null, article: candidate.article.slice(0, 100), reference: candidate.reference?.slice(0, 50),
          fournisseur: candidate.fournisseur?.slice(0, 80) };
      });
      return list(candidates, { ligne: item.id, libelle: item.title.slice(0, 80), indication: "Aucun choix enregistré. Le chiffreur choisit l’article ou l’offre dans la grille." });
    })] : []),
    tool("lire_devis", "Consulter les montants du devis affiché sans changer l’écran.", empty, true, (_, _signal, { meta }) => {
      const { totals, v3Summary } = meta.summaryBarProps;
      const margin = v3Summary && readEstimateV3SummaryMargin(v3Summary);
      return { affaire: meta.toolbarProps.projectName.slice(0, 120), version: meta.toolbarProps.versionNumber,
        statut: meta.toolbarProps.status, lignes: lines().length,
        ht: money(v3Summary === undefined ? totals?.saleTotalCents : v3Summary?.totalHtCents),
        taux_tva_pct: v3Summary === undefined ? [meta.summaryBarProps.taxRateBp / 100] : v3Summary?.taxByRate.map(row => row.rateBp / 100) ?? [],
        montant_tva: money(v3Summary === undefined ? totals?.taxCents : v3Summary?.totalTaxCents),
        ttc: money(v3Summary === undefined ? totals?.roundedTtcCents : v3Summary?.payableTtcCents),
        marge: v3Summary === undefined && totals ? `${((totals.appliedMarginMultiplier - 1) * 100).toFixed(0)}%` : money(margin?.marginCents),
        provisoire: Boolean(meta.summaryBarProps.missingSupplyCostCount) };
    }),
    ...(isAdmin ? [tool("lire_historique_devis", "Consulter les derniers événements du journal sans changer l’écran.", empty, true, async (_, signal) => {
      if (!read().meta.drawerProps.isAdmin) return { erreur: "Journal indisponible." };
      const events = await fetchEstimateVersionEvents(versionId, { signal });
      if (!read().meta.drawerProps.isAdmin) return { erreur: "Journal indisponible." };
      return list(events.toSorted((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)).map(event => ({
        evenement: event.eventType.slice(0, 60), date: event.occurredAt.slice(0, 40), auteur: event.actorName?.slice(0, 60) ?? null,
      })));
    })] : []),
    tool("lire_blocages_envoi", "Lire ce qui bloque l’envoi du devis : envoi possible ou non, blocages (avec la possibilité ou non de les forcer) et avertissements. Avec inclure_lignes, indiquer les lignes concernées.", z.strictObject({ inclure_lignes: z.boolean().optional() }), true, async ({ inclure_lignes }, signal) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!read().canReadSendControl) return { erreur: "Accès au contrôle refusé." };
        if (editorHasPendingChanges(read().meta) || editing()) return awaitingSave;
        const token = read().meta.getVersionToken();
        if (!token) return { erreur: "Version du devis indisponible." };
        const gating = await untilAbort(fetchEstimateSendGating(versionId, signal), signal);
        if (!read().canReadSendControl) return { erreur: "Accès au contrôle refusé." };
        if (editorHasPendingChanges(read().meta) || editing()) return awaitingSave;
        if (token !== read().meta.getVersionToken()) continue;
        if (gating.draft === false) return { brouillon: false, envoi_possible: false };
        const reload = { erreur: "Rechargez le devis pour consulter la version enregistrée." };
        if (!gating.draft || !gating.versionUpdatedAt || !sameEstimateVersionToken(gating.versionUpdatedAt, token)) return reload;
        const scope = { versionId, projectId: read().meta.projectId, lines: inclure_lignes ? estimateLinesInOrder(read().meta.editorTableProps.items) : [] };
        const known = new Set(lines().map(line => line.id));
        const flags = [...gating.blockingFlags, ...gating.warningFlags];
        if (flags.some(flag => {
          const ids = sendControlLineIds(flag, versionId);
          return ids.length > 0 && (ids.length !== flag.count || ids.some(id => !known.has(id)));
        })) return reload;
        const format = (flags: typeof gating.blockingFlags) => presentClientSendBlockerFlags(flags, scope).map(flag => ({
          libelle: flag.label.slice(0, 100), nombre: flag.count,
          ...(flag.forcing && { forcage: sendBlockerForcingLabel(flag.forcing) }),
          ...(inclure_lignes && flag.target.kind === "lines" && {
            lignes: flag.target.lines.map(line => ({ ligne: line.id, libelle: line.title.slice(0, 60) })), autres_lignes: flag.target.more,
          }),
        }));
        const blocking = format(gating.blockingFlags);
        const warnings = format(gating.warningFlags);
        const result = { envoi_possible: !blocking.length, brouillon: true, bloquants: blocking.slice(0, 8),
          avertissements: warnings.slice(0, Math.max(0, 8 - blocking.length)), autres: 0 };
        result.autres = blocking.length + warnings.length - result.bloquants.length - result.avertissements.length;
        while (JSON.stringify(result).length > 1500) {
          (result.avertissements.length ? result.avertissements : result.bloquants).pop();
          result.autres++;
        }
        return result;
      }
      return { erreur: "Le devis a changé pendant trois lectures. Relancez le contrôle après enregistrement." };
    }),
    tool("lister_sections_devis", "Retrouver les sections du devis par numéro ou titre, hors kits.", z.strictObject({
      texte: z.string().trim().min(1).max(120).optional(),
    }), true, ({ texte }, _signal, { meta }) => {
      const items = meta.editorTableProps.items;
      const numbers = computeEstimateItemNumbering(items);
      const hidden = kitComponentIds(items);
      const term = texte?.toLocaleLowerCase("fr");
      return list(items.flatMap(item => {
        if (item.item_type !== "section" || isKitSection(item) || hidden.has(item.id) || isPendingCreateEstimateItem(item)) return [];
        const numero = numbers[item.id];
        if (term && ![numero, item.title].join(" ").toLocaleLowerCase("fr").includes(term)) return [];
        return [{ section: item.id, numero, titre: item.title.slice(0, 80), niveau: numero.split(".").length }];
      }).sort((a, b) => a.numero.localeCompare(b.numero, "fr", { numeric: true })));
    }),
    tool("filtrer_lignes_devis", "Rechercher des lignes par cases cochées, section parente, texte, prix manquant, quantité nulle ou taux de marque inférieur au pourcentage indiqué, sans changer l’écran.",
      z.strictObject({ section: z.uuid().optional(), texte: z.string().trim().min(1).max(120).optional(), sans_prix: z.boolean().optional(),
        cochees: z.boolean().optional(), quantite_zero: z.boolean().optional(), marge_sous: z.number().optional() }), true, (filters, _signal, { meta }) => {
        const table = meta.editorTableProps;
        if (filters.marge_sous !== undefined && !read().gridColumns.current.has("marque")) {
          return { erreur: "La colonne Marque % est masquée." };
        }
        const { v3Grid } = meta;
        const v3Margin = (item: { id: string }) => v3Grid && readEstimateV3LineMargin(v3Grid.lines.get(item.id) ?? null, v3Grid.isFrozen);
        if (filters.marge_sous !== undefined && v3Grid && lines().some(item => !v3Margin(item))) {
          return { erreur: "La marge des lignes de ce devis émis est indisponible." };
        }
        const checked = filters.cochees ? new Set(read().gridSelection.current?.checked) : null;
        const matches = lines().filter(item => {
          if (isPendingCreateEstimateItem(item)) return false;
          if (checked && !checked.has(item.id)) return false;
          if (filters.section && filters.section !== item.parent_id) return false;
          if (filters.texte && !item.title.toLocaleLowerCase("fr").includes(filters.texte.toLocaleLowerCase("fr"))) return false;
          if (filters.sans_prix && !table.qualityFlagsByItemId[item.id]?.includes("missing_price")) return false;
          if (filters.quantite_zero && item.quantity !== 0) return false;
          if (filters.marge_sous === undefined) return true;
          const { markupRatio } = v3Margin(item) ?? computeEstimateLineMargin({ item, laborRoles: table.laborRoles, isLaborSplitEnabled: Boolean(table.isLaborSplitEnabled) });
          return markupRatio !== null && markupRatio * 100 < filters.marge_sous;
        });
        return list(matches.map(item => ({ ligne: item.id, libelle: item.title.slice(0, 80), quantite: item.quantity })));
      }),
    lineTool("comparer_offres_fournisseurs", "Comparer les offres fournisseurs pour cette ligne, trouver la moins chère applicable et l’économie HT sur la quantité du devis.", true, async (item, signal) => {
      const unavailable = { erreur: "Comparaison fournisseurs indisponible." };
      if (!read().canReadSendControl || !read().comparableLine?.current?.(item)) return { erreur: "Comparaison indisponible : vérifiez l’accès au devis, l’enregistrement de la ligne ou une conversion en cours." };
      if (editorHasPendingChanges(read().meta) || editing()) return awaitingSave;
      const meta = read().meta;
      const token = meta.getVersionToken();
      if (!token) return unavailable;
      const unit = estimateLineUnit(item, meta.v3Grid ? 3 : 1);
      const { quantity, title, selected_supplier_price_id: retained, unit_price_ht_cents: price } = item;
      const currency = meta.summaryBarProps.currency;
      let comparison;
      try {
        comparison = await untilAbort(fetchSupplierComparisons(versionId, item.id, signal), signal);
      } catch (error) {
        if (error instanceof Error && "status" in error && error.status === 409) {
          return { erreur: "Rechargez le devis et les offres avant de comparer." };
        }
        return unavailable;
      }
      const latest = read().meta;
      if (!read().canReadSendControl || comparison.item_id !== item.id) return unavailable;
      if (editorHasPendingChanges(latest) || editing()) return awaitingSave;
      const current = lines().find(row => row.id === item.id);
      if (!current || !read().comparableLine?.current?.(current) || latest.getVersionToken() !== token ||
        current.quantity !== quantity || current.title !== title || current.selected_supplier_price_id !== retained ||
        current.unit_price_ht_cents !== price || latest.summaryBarProps.currency !== currency ||
        estimateLineUnit(current, latest.v3Grid ? 3 : 1) !== unit) {
        return { erreur: "Le devis a changé. Relisez la ligne après enregistrement." };
      }
      if (!comparison.versionUpdatedAt || !sameEstimateVersionToken(comparison.versionUpdatedAt, token) ||
        comparison.quantity !== quantity || comparison.unit !== (unit?.trim() || null) ||
        comparison.selected_supplier_price_id !== (retained ?? null) || comparison.unit_price_ht_cents !== price) {
        return { erreur: "Rechargez le devis pour consulter la version enregistrée." };
      }
      return quoteSupplierComparison(current, comparison, unit, currency, Boolean(latest.v3Grid));
    }),
    lineTool("lire_ligne_devis", "Lire le détail d’une ligne dans les colonnes affichées : quantité, fourniture, heures, déboursé sec, coefficients et offre fournisseur retenue (fournisseur et référence).", true, item =>
      quoteLineDetail(item, read().meta, read().gridColumns.current, read().offerCache?.current[item.id])),
    lineTool("lire_source_quantite", "Lire la provenance documentée de la quantité sans changer l’écran.", true, item => {
      const proof = verticalLineProof(item.source_metadata);
      const origin = z.object({ mapped_row_id: z.uuid() }).safeParse(item.source_metadata);
      const dpgf = item.source_provider === "dpgf" ? { ligne: origin.success ? origin.data.mapped_row_id : null,
        fichier: item.source_file_name?.slice(0, 80) ?? null, page: item.source_page } : null;
      if (proof) return { origine: proof.plans.length ? "plans et liaisons verticales" : "liaisons verticales",
        ...describeVerticalProof(proof), import_dpgf: dpgf };
      const ids = estimateLineTakeoffItemIds(item.source_metadata, item.source_job_id);
      return { origine: ids.length ? "métré" : item.source_provider?.slice(0, 50) ?? "inconnue", metre: item.source_job_id ?? null, import_dpgf: dpgf,
        plan: item.source_provider === "takeoff" ? { fichier: item.source_file_name?.slice(0, 80) ?? null, page: item.source_page } : null, ...list(ids.map(poste => ({ poste }))) };
    }),
    tool("comparer_devis_metre", "Comparer les quantités du devis aux quantités retenues du rapprochement DPGF du métré indiqué ou de l’unique métré de l’affaire.",
      z.strictObject({ metre: z.uuid().optional() }), true, async ({ metre }, signal) => {
        if (!metre) {
          const projectId = read().meta.projectId;
          if (!projectId) return { erreur: "Affaire indisponible." };
          const { jobs, pagination } = await listTakeoffJobs({ project_id: projectId, limit: 8 }, { signal });
          if (!jobs.length) return { erreur: "Aucun métré dans cette affaire." };
          if (pagination.total !== 1) return list(jobs.map(job => ({
            metre: job.id, nom: job.source_file_name?.slice(0, 80) ?? "Fichier inconnu", statut: job.status,
          })), { erreur: "Plusieurs métrés dans cette affaire. Précisez metre." }, pagination.total);
          metre = jobs[0].id;
        }
        let comparison: Awaited<ReturnType<typeof fetchAllTakeoffDpgfQuantities>>;
        try {
          comparison = await fetchAllTakeoffDpgfQuantities(metre, versionId, { signal });
        } catch (error) {
          if (isTakeoffApiError(error) && error.status === 409 && error.code === "CONFLICT" && isRecord(error.details)
            && error.details.version_id === versionId && error.details.job_id === metre) {
            return { erreur: "Ce métré n’est pas rattaché à la version affichée du devis." };
          }
          throw error;
        }
        const items = new Map(lines().map(item => [item.id, item]));
        return list(comparison.rows.flatMap(row => {
          const item = items.get(row.line_id);
          const retenue = row.retained_quantity;
          return item && retenue !== null && retenue !== item.quantity ? [{ ligne: item.id, libelle: item.title.slice(0, 80), devis: item.quantity, retenue }] : [];
        }));
      }),
    tool("expliquer_ecart_versions", "Comparer la version affichée à une version de la même affaire (par défaut la précédente) et lire les changements par section.",
      z.strictObject({ version_precedente: z.uuid().optional() }), true, async ({ version_precedente }, signal) => {
        const response = await fetch(`/api/estimates/${versionId}/changelog${version_precedente ? `?compare=${version_precedente}` : ""}`, { signal });
        if (!response.ok) return { erreur: !version_precedente && response.status === 404 ? "Aucune version précédente accessible dans cette affaire." : "Impossible de comparer ces versions." };
        const section = z.object({ label: z.string(), deltaHtCents: z.number(), changes: z.array(z.object({
          designation: z.string(), changeType: z.string(), entityType: z.string(),
        })) });
        const payload = z.object({ data: z.object({ currentVersionId: z.literal(versionId), previousVersionId: version_precedente ? z.literal(version_precedente) : z.uuid(), previousVersionLabel: z.string(),
          changelog: z.object({ sections: z.array(section), summary: z.object({ deltaHtCents: z.number(), deltaTtcCents: z.number() }) }) }) }).parse(await response.json());
        return list(payload.data.changelog.sections.flatMap(group => group.changes.map(change => ({
          section: group.label.slice(0, 60), ecart_ht_section: money(group.deltaHtCents), libelle: change.designation.slice(0, 80),
          changement: change.changeType.slice(0, 30), type: change.entityType.slice(0, 20),
        }))), { version_precedente: payload.data.previousVersionId, libelle_version: payload.data.previousVersionLabel.slice(0, 100), ecart_ht: money(payload.data.changelog.summary.deltaHtCents), ecart_ttc: money(payload.data.changelog.summary.deltaTtcCents) });
      }),
    lineTool("ouvrir_metre_ligne", "Ouvre le poste lié à cette ligne DPGF en lecture seule. Utiliser ligne de filtrer_lignes_devis. Si plusieurs plans contribuent, le premier s’affiche. Vérifier la destination avec lire_contexte_metre et le détail avec lister_preuves_poste et selection=true.", false, async ({ id: ligne }, signal, stillSelected) => {
      const token = read().meta.getVersionToken();
      const pending = () => editorHasPendingChanges(read().meta) || read().meta.toolbarProps.autoSaveStatus === "error";
      if (pending() || active.current) return awaitingSave;
      const result = await untilAbort(readEstimateLineTakeoffPlan(versionId, ligne), signal);
      if (pending() || active.current) return awaitingSave;
      if (read().versionId !== versionId || token !== read().meta.getVersionToken() || !lines().some(row => row.id === ligne)) {
        return { erreur: "Le devis a changé. Relisez la ligne avant d’ouvrir son métré." };
      }
      if (!result.ok) return { erreur: result.error.slice(0, 200) };
      if (!stillSelected() || signal.aborted || editing() || location.pathname !== `/dashboard/estimates/${versionId}/edit`) return { erreur: "Navigation interrompue." };
      navigate(result.href);
      return { ligne, ...(result.planCount > 1 && { nombrePlans: result.planCount }) };
    }),
    lineTool("ouvrir_ligne_devis", "Centrer et focaliser une ligne du devis pour la consulter.", false, item =>
      read().showLine(item.id) ? {} : missing),
    tool("ouvrir_reglages_devis", "Afficher la rubrique demandée des réglages sans modifier ses valeurs.",
      z.strictObject({ rubrique: z.enum(["marge", "remise", "tva", "arrondi"]) }), false, ({ rubrique }) => {
        if (!settingsAnchor(settings[rubrique], Boolean(read().meta.drawerProps.v3Settings))) return { erreur: "Ce moteur utilise des coefficients de vente." };
        read().meta.summaryBarProps.onOpenSettings(settings[rubrique]);
        return { rubrique };
      }),
  ];
}

export function EstimatePageTools(props: Props) {
  const { meta, versionId } = props;
  const router = useRouter();
  const [structure, setStructure] = useState<StructureProposal | null>(null);
  const closeStructure = useCallback(() => setStructure(current => current === structure ? null : current), [structure]);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; }, [props]);
  const isAdmin = meta.drawerProps.isAdmin;
  const editable = writable(props);
  const lookup = useRef<AbortController | null>(null);
  const active = useRef<ProposalSession | null>(null);
  useLayoutEffect(() => {
    if (lookup.current && (!editable || editorHasPendingChanges(meta))) lookup.current.abort();
    if (active.current && !active.current.valid()) active.current.finish();
  });
  useLayoutEffect(() => () => active.current?.finish(), []);
  const tools = useMemo(() => build(setStructure, lookup, active, versionId, isAdmin, editable, () => latest.current, href => router.push(href)), [versionId, isAdmin, editable, router]);
  const declared = useMemo(() => tools.filter(tool => tool.name === "lire_blocages_envoi" ? props.canReadSendControl : !props.onlySendControl &&
    (tool.name !== "comparer_offres_fournisseurs" || props.canReadSendControl)), [tools, props.canReadSendControl, props.onlySendControl]);
  useWebMcpTools(true, declared);
  return structure && meta.editorTableProps.appendSections ? <StructureProposalDialog proposal={structure} append={meta.editorTableProps.appendSections} key={structure.id} close={closeStructure} /> : null;
}
