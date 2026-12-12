import "server-only";

import { createHash } from "node:crypto";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { AssistantToolError } from "@/lib/assistant/loop";
import { isPoseOnlyLine, poseOnlyDesignation } from "@/lib/estimates/line-nature";
import { usesEstimateV3LaborSplit } from "@/lib/estimates/v3-export";
import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import { requireEstimateEngineVersion, usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";
import { computeVersionBreakdown } from "@/lib/estimates/engine/compute";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { getVersionAccessOrThrow, type EmbeddedProjectAccess, type AuthenticatedContext } from "@/lib/estimates/server-context";
import { readSourceCoverage } from "@/lib/estimates/source-coverage-server";
import { getEstimateSupplierComparisons } from "@/lib/estimates/supplier-comparison-server";
import { readSelectedSupplierDetails } from "@/lib/estimates/supplier-offer-conditions";
import { buildEstimateV3Input } from "@/lib/estimates/v3-persistence";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import { resolveEstimateV3LineContext } from "@/lib/estimates/version-totals";
import { foldWords } from "@/lib/text/fold";
import { normalizeEstimateCurrency } from "@/lib/money";
import type { Database } from "@/types/database";
import { baskets } from "./baskets";
import { localDetail, pageOf, type Analysis, type ReviewQuery } from "./contract";
import { documentReview, type OfferFacts, type Prescription } from "./documents";
import { examineLines, matches, moneyFor, reviewLines, type Item } from "./lines";
import { planReview } from "./plans-server";

type Version = Database["public"]["Tables"]["estimate_versions"]["Row"];
const changed = "Le devis a changé. Rechargez la version avant de reprendre le contrôle.";

function versionFor(member: AuthenticatedContext, versionId: string) {
  return getVersionAccessOrThrow<Version, EmbeddedProjectAccess>(member.supabase, versionId, member, {
    mode: "owner_or_admin", versionColumns: "*", projectColumns: "name,client_name",
  });
}

async function requirements(version: string, signal: AbortSignal) {
  const entries: Prescription[] = [];
  let reference: string | undefined;
  let pages = 0;
  let afterId: string | undefined;
  do {
    const part = await readSourceCoverage(version, { limit: 100, afterId }, { signal });
    const key = JSON.stringify([part.referenceRevision, part.activeCopyId]);
    if (reference && reference !== key) throw new AssistantToolError("Le CCTP a changé. Relancez la revue.");
    reference = key;
    entries.push(...part.requirements.filter(item => !item.archived));
    afterId = part.nextAfterId ?? undefined;
  } while (afterId && ++pages < 5);
  return { entries, partial: Boolean(afterId) };
}

async function pastCadences(member: AuthenticatedContext, version: Version, reference: string) {
  const { supabase, tenantId } = member;
  const { version: previous } = await versionFor(member, reference);
  if (previous.project_id !== version.project_id || !usesPerUnitLabor(requireEstimateEngineVersion(previous)) || previous.id === version.id ||
      !["accepted", "sent"].includes(previous.status)) throw new AssistantToolError("Choisissez une version envoyée ou acceptée de la même affaire.");
  const items = await readAllEstimateItems({ supabase, tenantId, versionId: previous.id, fresh: true });
  const result = new Map<string, number[]>();
  for (const item of items) {
    if (item.item_type !== "line" || item.pricing_status !== "priced") continue;
    const key = JSON.stringify([item.product_id || foldWords(item.title), item.unit_code, item.line_nature]);
    const values = result.get(key) ?? [];
    // A reference uses its frozen labor context, never today's tenant setting or the mere presence of totals.
    const split = usesEstimateV3LaborSplit({version:previous}, item);
    const cadence = split ? (item.h_mo_atelier_per_unit ?? 0) + (item.h_mo_chantier_per_unit ?? 0) : item.h_mo_per_unit;
    if (!cadence) continue;
    values.push(cadence);
    result.set(key, values);
  }
  await assertEstimateVersionUnchanged({ supabase, version: previous });
  return result;
}



export async function reviewDraft(member: AuthenticatedContext, input: {
  projectId: string; versionId: string; query: ReviewQuery; token?: string; signal: AbortSignal;
}) {
  const { supabase, tenantId } = member;
  const { versionId, projectId, query, signal } = input;
  signal.throwIfAborted();
  const { version, project } = await versionFor(member, versionId);
  if (project.id !== projectId || version.project_id !== projectId) throw new AssistantToolError("Le devis n’appartient pas à cette affaire.");
  if (version.status !== "draft" || !usesPerUnitLabor(requireEstimateEngineVersion(version))) throw new AssistantToolError("La revue nécessite un brouillon au moteur 3.");
  if (input.token !== undefined && !sameEstimateVersionToken(input.token, version.updated_at)) throw new AssistantToolError(changed);
  const currency = normalizeEstimateCurrency(version.currency ?? "EUR");
  if (!currency) throw new AssistantToolError("Devise du devis non reconnue.");
  const money = moneyFor(currency);
  let analysis: Analysis;
  let facts: OfferFacts | undefined;
  let references: { id: string; label: string }[] | undefined;
  if (query.theme === "pose" && input.token && !query.debut) {
    const { data, error } = await supabase.from("estimate_versions")
      .select("id, version_number, variant_label, calc_engine_version, status")
      .eq("tenant_id", tenantId).eq("project_id", projectId).in("status", ["accepted", "sent"]).eq("calc_engine_version", 3)
      .order("version_number", { ascending: false }).limit(50);
    if (!error) references = (data ?? []).filter(v => usesPerUnitLabor(requireEstimateEngineVersion(v))).map(v => ({
      id: v.id, label: ["V" + v.version_number, v.variant_label, v.status === "sent" ? "envoyée" : "acceptée"].filter(Boolean).join(" · "),
    }));
  }
  if (["reseaux","repetitions","detail"].includes(query.theme)) {
    analysis = await planReview(projectId, query, signal);
  } else {
    const items = await readAllEstimateItems({ supabase, tenantId, versionId, fresh: true });
    const context = await resolveEstimateV3LineContext({ supabase, tenantId, version, projectUserId: project.user_id, lineItems: items });
    const compute = (lines: Item[]) => computeVersionBreakdown({ calcEngineVersion: 3, v3: buildEstimateV3Input({ version, lines, ...context }) });
    const breakdown = compute(items);
    const lines = reviewLines(items, breakdown);
    const total = money(breakdown.totals.total_ht_cents);
    const clauses = version.exclusions ?? "";
    signal.throwIfAborted();
    if (query.theme === "achats") {
      const requested = lines.filter(l => l.nature !== "pose_only" && l.nature !== "labor_only" && (l.priced || l.status === "not_priced") &&
        matches([l.section, l.name].join(" "), query.recherche));
      if (requested.length > 200) throw new AssistantToolError("Précisez la rubrique à comparer pour rester sous 200 lignes.");
      const prices = requested.length ? (await getEstimateSupplierComparisons(versionId, requested.map(l => l.id))).comparisons : [];
      if (prices.some(c => !c.versionUpdatedAt || !sameEstimateVersionToken(c.versionUpdatedAt, version.updated_at))) throw new AssistantToolError(changed);
      analysis = baskets(requested, prices, query, currency, money);
    } else if (query.theme === "contradictions" || query.theme === "decision") {
      const { entries, partial } = await requirements(versionId, signal);
      analysis = documentReview(lines, clauses, entries, query, money);
      if (query.theme === "decision" && query.quantite != null) {
        const target = lines.find(l => l.id === query.ligne);
        if (!query.decision || !target?.priced) throw new AssistantToolError("Décrivez la décision et choisissez une ligne chiffrée pour simuler sa quantité.");
        const revised = items.map(i => i.id === target.id ? { ...i, quantity: query.quantite! } : i);
        const after = compute(revised);
        const projected = reviewLines(revised, after).find(l => l.id === target.id);
        if (!projected || after.warnings.some(w => w.code === "ESTIMATE_V3_LABOR_RATE_MISSING" && w.line_id === target.id)) {
          throw new AssistantToolError("Taux ou prix manquant. Complétez cette ligne avant de simuler la quantité.");
        }
        analysis.cards.unshift({ titre: "Effet sur " + target.name, ligne: target.id, niveau: "controle",
          constat: `${target.qty ?? "?"} → ${query.quantite} ${target.unit} · ${target.hours ?? "—"} → ${projected.hours ?? "—"} h. Total HT ${total} → ${money(after.totals.total_ht_cents)}. Écart ${money(after.totals.total_ht_cents - breakdown.totals.total_ht_cents)}.`,
          proposition: "Revoir le métré et les conditions d’achat avant de reprendre la quantité. Les autres lignes restent inchangées." });
      }
      if (partial) analysis.notes.push("Analyse limitée aux 500 premières exigences.");
      if (!entries.length) analysis.notes.push("Aucune exigence enregistrée. Faites lire les pièces sources par l’assistant.");
    } else if (query.theme === "offre") {
      const hidden = kitComponentIds(items);
      const designation = (item: Item) => isPoseOnlyLine(item) ? poseOnlyDesignation(item.title) : item.title;
      const titles = new Map(items.map(item => [item.id, designation(item)]));
      facts = { total, date: version.date_devis ?? "", version: version.version_number ?? 0, client: project.client_name,
        clauses, rows: lines.flatMap(l => hidden.has(l.id) || !l.priced || !l.pu ? [] : [{
          id: l.id, label: titles.get(l.id)!, quantity: l.qty, pu: l.pu, gross: l.gross,
        }]), labels: items.filter(item => !hidden.has(item.id) && (item.item_type === "line" || isKitSection(item))).map(designation) };
      analysis = { cards: [
        { titre: project.client_name ?? "Client à renseigner", niveau: project.client_name ? "info" : "alerte", constat: `V${facts.version} · ${facts.date} · ${total} HT` },
        { titre: "Précisions du devis", niveau: "info", constat: clauses || "Aucune précision enregistrée." },
        ...lines.filter(l => l.status === "not_priced" || (l.priced && !l.pu)).map(l => ({ titre: l.name, ligne: l.id, niveau: "controle" as const, constat: "Prix absent ou nul, vérifiez la réserve dans le document." })),
      ], notes: ["Référence du brouillon uniquement. Dans la revue, sélectionnez les fichiers PDF et Excel pour les confronter à cette référence."] };
    } else {
      if (query.theme === "ensembles" || query.theme === "risques") {
        const ids = items.flatMap(i => i.selected_supplier_price_id ? [i.selected_supplier_price_id] : []);
        const offers = await readSelectedSupplierDetails(supabase, tenantId, ids);
        const today = new Date().toISOString().slice(0,10);
        const byId = new Map(items.map(item => [item.id, item]));
        for (const l of lines) {
          const id = byId.get(l.id)?.selected_supplier_price_id;
          if (!id) continue;
          const offer = offers.get(id);
          l.source = offer ? [offer.name, offer.reference, offer.valid_to && "Valable jusqu’au " + offer.valid_to].filter(Boolean).join(" · ") : "Offre introuvable";
          l.stale = !offer || Boolean((offer.valid_to && offer.valid_to < today) || (offer.valid_from && offer.valid_from > today));
        }
      }
      const history = query.theme === "pose" && query.reference ? await pastCadences(member, version, query.reference) : undefined;
      analysis = examineLines(lines, query, money, history);
      if (query.theme === "pose" && query.heuresParUnite != null) {
        const target = lines.find(l => l.id === query.ligne);
        if (!target?.priced || target.nature === "supply_only" || target.split || !analysis.cards.length) {
          throw new AssistantToolError("Choisissez une ligne chiffrée avec pose non ventilée pour simuler sa cadence.");
        }
        const after = compute(items.map(item => item.id === target.id ? { ...item, h_mo_per_unit: query.heuresParUnite! } : item));
        const simulated = after.lines.find(l => l.id === target.id);
        if (!simulated || after.warnings.some(w => w.code === "ESTIMATE_V3_LABOR_RATE_MISSING" && w.line_id === target.id)) {
          throw new AssistantToolError("Le taux horaire de la ligne doit être renseigné.");
        }
        analysis.cards.unshift({ titre: "Simulation · " + target.name, ligne: target.id, niveau: "controle",
          constat: `${target.hours ?? "—"} → ${simulated.h_mo ?? "—"} h. Total HT ${total} → ${money(after.totals.total_ht_cents)}. Écart ${money(after.totals.total_ht_cents - breakdown.totals.total_ht_cents)}. Aucun enregistrement.` });
      }
      if (breakdown.warnings.some(w => w.code === "ESTIMATE_V3_LABOR_RATE_MISSING")) analysis.notes.push("Certaines lignes n’ont pas de taux horaire. Vérifiez les montants.");
    }
  }
  signal.throwIfAborted();
  await assertEstimateVersionUnchanged({ supabase, version });
  // Prices, prescriptions and plan readings can change without touching estimate_versions.
  const empreinte = createHash("sha256").update(JSON.stringify([version.id, version.updated_at, query.theme, analysis, facts])).digest("hex");
  if (query.debut && query.empreinte !== empreinte) throw new AssistantToolError("Les données de la revue ont changé. Relancez le contrôle.");
  return { report: pageOf(analysis, query, version.id, version.updated_at, currency, empreinte), facts, references };
}

/** The conversation must still have access to this project, in addition to the editor's owner check. */
export async function assistantReview(projectId: string, versionId: string, query: ReviewQuery, signal: AbortSignal) {
  if (query.theme === "detail") throw new AssistantToolError(localDetail);
  const { context } = await requireAffaireAccess(projectId, "read");
  return (await reviewDraft(context, { projectId, versionId, query, signal })).report;
}
