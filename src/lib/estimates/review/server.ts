import "server-only";
import { splitBasis } from "../offer-basis";

import { createHash } from "node:crypto";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { AssistantToolError } from "@/lib/assistant/loop";
import { offerRows } from "./offer-rows";
import type { BeforeSendDetails } from "./before-send-summary";
import { usesEstimateV3LaborSplit } from "@/lib/estimates/v3-export";
import { requireEstimateEngineVersion, usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";
import { computeVersionBreakdown } from "@/lib/estimates/engine/compute";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { getVersionAccessOrThrow, type EmbeddedProjectAccess, type AuthenticatedContext } from "@/lib/estimates/server-context";
import { requirements } from "./requirements-server";
import { getEstimateSupplierComparisons } from "@/lib/estimates/supplier-comparison-server";
import { readSelectedSupplierDetails } from "@/lib/estimates/supplier-offer-conditions";
import { buildEstimateV3Input } from "@/lib/estimates/v3-persistence";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import { resolveEstimateV3LineContext } from "@/lib/estimates/version-totals";
import { normalizeEstimateCurrency } from "@/lib/money";
import type { Database } from "@/types/database";
import { baskets } from "./baskets";
import { localDetail, pageOf, type Analysis, type ReviewQuery } from "./contract";
import { documentReview, type OfferFacts } from "./documents";
import { examineLines, lineCadence, matches, moneyFor, reviewLines, type Item } from "./lines";
import { planReview } from "./plans-server";

type Version = Database["public"]["Tables"]["estimate_versions"]["Row"];
const changed = "Le devis a changé. Rechargez la version avant de reprendre le contrôle.";

export function reviewVersionFor(member: AuthenticatedContext, versionId: string) {
  return getVersionAccessOrThrow<Version, EmbeddedProjectAccess>(member.supabase, versionId, member, {
    mode: "owner_or_admin", reportReadFailure: true, versionColumns: "*", projectColumns: "name,client_name,notes",
  });
}

async function pastCadences(member: AuthenticatedContext, version: Version, reference: string) {
  const { supabase, tenantId } = member;
  const { version: previous } = await reviewVersionFor(member, reference);
  if (previous.project_id !== version.project_id || !usesPerUnitLabor(requireEstimateEngineVersion(previous)) || previous.id === version.id ||
      !["accepted", "sent"].includes(previous.status)) throw new AssistantToolError("Choisissez une version envoyée ou acceptée de la même affaire.");
  const items = await readAllEstimateItems({ supabase, tenantId, versionId: previous.id, fresh: true });
  const result = new Map<string, number[]>();
  for (const item of items) {
    if (item.item_type !== "line" || item.pricing_status !== "priced") continue;
    // A reference uses its frozen labor context, never today's tenant setting or the mere presence of totals.
    const split = usesEstimateV3LaborSplit({ version: previous }, item);
    const { key, cadence } = lineCadence(item, split);
    if (!cadence) continue;
    const values = result.get(key) ?? [];
    values.push(cadence);
    result.set(key, values);
  }
  await assertEstimateVersionUnchanged({ supabase, version: previous });
  return result;
}



export async function reviewDraft(member: AuthenticatedContext, input: {
  projectId: string; versionId: string; query: ReviewQuery; token?: string; signal: AbortSignal;
  memberReview?: boolean; dpgfReference?: string;
}) {
  const { supabase, tenantId } = member;
  const { versionId, projectId, query, signal } = input;
  signal.throwIfAborted();
  const { version, project } = await reviewVersionFor(member, versionId);
  if (project.id !== projectId || version.project_id !== projectId) throw new AssistantToolError("Le devis n’appartient pas à cette affaire.");
  if (version.status !== "draft" || !usesPerUnitLabor(requireEstimateEngineVersion(version))) throw new AssistantToolError("La revue nécessite un brouillon au moteur 3.");
  if (input.token !== undefined && !sameEstimateVersionToken(input.token, version.updated_at)) throw new AssistantToolError(changed);
  const currency = normalizeEstimateCurrency(version.currency ?? "EUR");
  if (!currency) throw new AssistantToolError("Devise du devis non reconnue.");
  const money = moneyFor(currency);
  let analysis: Analysis & { details?: BeforeSendDetails };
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
    const unreadableOfferChoiceIds = new Set<string>();
    const items = await readAllEstimateItems({ supabase, tenantId, versionId: version.id, sizeHint: version, fresh: true, unreadableOfferChoiceIds });
    const context = await resolveEstimateV3LineContext({ supabase, tenantId, version, projectUserId: project.user_id, lineItems: items });
    const compute = (lines: Item[]) => computeVersionBreakdown({ calcEngineVersion: 3, v3: buildEstimateV3Input({ version, lines, ...context }) });
    const breakdown = compute(items);
    const lines = reviewLines(items, breakdown);
    const total = money(breakdown.totals.total_ht_cents);
    const clauses = splitBasis(version.exclusions).limits;
    signal.throwIfAborted();
    if (query.theme === "avant_envoi") {
      const { beforeSend } = await import("./before-send-server");
      analysis = await beforeSend({ member, projectId, versionId, unreadableOfferChoiceIds,
        readBlockers: async () => {
          const { studyBlockers } = await import("../gating");
          return studyBlockers({ supabase, tenantId, version, project }, items, unreadableOfferChoiceIds);
        },
        number: version.version_number ?? 0, signal,
        local: Boolean(input.memberReview && input.token), dpgfReference: input.dpgfReference,
        currency, clauses, items, lines, stored: version.total_ht_cents,
        calculated: breakdown.totals.total_ht_cents,
        missingRates: new Set(breakdown.warnings.filter(w => w.code === "ESTIMATE_V3_LABOR_RATE_MISSING").map(w => w.line_id)) });
    } else if (query.theme === "achats") {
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
      facts = { totalCents: breakdown.totals.total_ht_cents, currency, date: version.date_devis ?? "",
        version: version.version_number ?? 0, client: project.client_name, clauses,
        ...offerRows(items, lines, breakdown.totals.discount_applied_cents > 0) };
      analysis = { cards: [
        { titre: project.client_name ?? "Client à renseigner", niveau: project.client_name ? "info" : "alerte", constat: `V${facts.version} · ${facts.date} · ${total} HT` },
        { titre: "Précisions du devis", niveau: "info", constat: clauses || "Aucune précision enregistrée." },
        ...lines.filter(l => l.status === "not_priced" || (l.priced && !l.pu)).map(l => ({ titre: l.name, ligne: l.id, niveau: "controle" as const, constat: "Prix absent ou nul, vérifiez la réserve dans le document." })),
      ], notes: ["La comparaison des fichiers PDF et Excel avec le brouillon se fait dans la revue, sur votre appareil."] };
    } else {
      if (query.theme === "ensembles" || query.theme === "risques") {
        const ids = items.flatMap(i => i.selected_supplier_price_id ? [i.selected_supplier_price_id] : []);
        const offers = await readSelectedSupplierDetails(supabase, tenantId, ids);
        const today = new Date().toISOString().slice(0,10);
        for (const l of lines) {
          const id = l.supplierPriceId;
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
  return { report: pageOf(analysis, query, version.id, version.updated_at, currency, empreinte), facts, references,
    details: analysis.details };
}

/** The conversation must still have access to this project, in addition to the editor's owner check. */
export async function assistantReview(projectId: string, versionId: string, query: ReviewQuery, signal: AbortSignal) {
  if (query.theme === "detail") throw new AssistantToolError(localDetail);
  const { context } = await requireAffaireAccess(projectId, "read");
  return (await reviewDraft(context, { projectId, versionId, query, signal })).report;
}
