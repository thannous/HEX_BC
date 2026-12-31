import "server-only";

import { prepareEstimateVersionExport } from "@/lib/estimates/export-stream";
import { sanitizeFilenameSegment } from "@/lib/estimates/legacy-export-projection";
import { assertEstimateVersionUnchanged } from "@/lib/estimates/read-all-items-server";
import { formatEstimateReference } from "@/lib/estimates/reference";
import { estimateStatusLabel } from "@/lib/estimates/status";
import { ApiError, conflict } from "@/lib/http/api-error";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import type { Selection } from "./selection";
import { excel, price, rows, type Context, type Output, type Sheet } from "./workbook";

async function versions({ supabase, tenantId, userId, isTenantAdmin, has }: Context) {
  const versions = await rows(() => {
    let query = supabase.from("estimate_versions").select(
      "id, project_id, version_number, variant_label, status, title, updated_at, content_revision, total_ht_cents, total_tax_cents, total_ttc_cents, date_devis, currency, seal_hash, estimate_projects!inner(id, name, reference, estimate_reference, client_name, is_archived)",
      { count: "exact" }
    ).eq("tenant_id", tenantId).eq("estimate_projects.tenant_id", tenantId);
    if (!isTenantAdmin) query = query.eq("estimate_projects.user_id", userId);
    if (!has("archived")) query = query.eq("estimate_projects.is_archived", false);
    return query.order("version_number", { ascending: false }).order("updated_at", { ascending: false });
  });
  return versions.map(({ estimate_projects, ...v }) => {
    const project = resolveEmbeddedOne(estimate_projects);
    if (!project || project.id !== v.project_id) throw new Error("Affaire introuvable.");
    return { ...v, project };
  });
}
type Version = Awaited<ReturnType<typeof versions>>[number];

/**
 * What an unfinished quote is refused for: it stays out of the archive, which says so. By name, since a database
 * failure is a 400 too (mapSupabaseError): it stops the archive, as any other error does.
 */
const UNFINISHED = new Set<string>(["ESTIMATE_V3_UNIT_REQUIRED", "ESTIMATE_LABOR_ROLE_REQUIRED", "ESTIMATE_PDF_PAGE_OVERFLOW"]);
const isUnfinished = (error: unknown): error is ApiError => error instanceof ApiError && UNFINISHED.has(error.code);

function labelOf({ project, version_number }: Version) {
  return [project.estimate_reference || project.reference, project.name, "V" + version_number].filter(Boolean).join(" · ");
}

/** Same ordering as listLatestEstimates. A second version never increases a project's total. */
function partition(ordered: Version[]) {
  const latest = new Map<string, Version>();
  const archived: Version[] = [];
  const history: Version[] = [];
  for (const version of ordered) {
    if (version.project.is_archived || version.status === "archived") archived.push(version);
    else if (latest.has(version.project_id)) history.push(version);
    else latest.set(version.project_id, version);
  }
  return { current: [...latest.values()], history, archived };
}

/** `remarks`: why the current amounts of a draft cannot be computed, by version. */
function summary({ has }: Context, { current, history, archived }: ReturnType<typeof partition>, remarks: ReadonlyMap<string, string>) {
  const amount = (v: Version, cents: number) => remarks.has(v.id) ? null : price(cents);
  const table = (title: string, list: Version[], remarked = false): Sheet => ({
    title,
    headers: ["Affaire", "Réf. affaire", "Réf. devis", "Version", "Variante", "Titre", "Statut", "Date devis", "HT", "Devise",
      ...(has("tax") ? ["Client", "TVA", "TTC"] : []), "Modifié le", "ID affaire", "ID version",
      ...(remarked ? ["Remarque"] : [])],
    rows: list.map(v => [v.project.name, v.project.reference, formatEstimateReference(v.project.estimate_reference, v.version_number), v.version_number, v.variant_label,
      v.title, estimateStatusLabel(v.status), v.date_devis, amount(v, v.total_ht_cents), v.currency,
      ...(has("tax") ? [v.project.client_name, amount(v, v.total_tax_cents), amount(v, v.total_ttc_cents)] : []),
      v.updated_at, v.project_id, v.id, ...(remarked ? [remarks.get(v.id)] : [])]),
  });
  const totals = new Map<string, { count: number; ht: number; tax: number; ttc: number }>();
  for (const v of current) {
    if (remarks.has(v.id)) continue;
    const sum = totals.get(v.currency) ?? { count: 0, ht: 0, tax: 0, ttc: 0 };
    sum.count++;
    sum.ht += v.total_ht_cents;
    sum.tax += v.total_tax_cents;
    sum.ttc += v.total_ttc_cents;
    totals.set(v.currency, sum);
  }
  const sheets: Sheet[] = [table("Devis courants", current, remarks.size > 0), {
    title: "Totaux courants",
    headers: ["Devise", "Affaires", "HT", ...(has("tax") ? ["TVA", "TTC"] : [])],
    rows: Array.from(totals, ([currency, t]) => [currency, t.count, price(t.ht),
      ...(has("tax") ? [price(t.tax), price(t.ttc)] : [])]),
  }];
  if (has("history")) sheets.push(table("Historique hors total", history));
  if (has("archived")) sheets.push(table("Archives hors total", archived));
  return sheets;
}

async function pdf(v: Version) {
  // Native read path only. Never publish, issue, validate or persist a draft preview.
  const { readNativeEstimatePdf } = await import("@/lib/estimates/pdf-generator");
  try {
    const { buffer } = await readNativeEstimatePdf(v.id, v.content_revision);
    return new Uint8Array(buffer);
  } catch (error) {
    if (isUnfinished(error)) throw error;
    throw conflict("Un PDF est indisponible. Réessayez sans les PDF ou choisissez un seul devis.");
  }
}

export async function estimateFiles(ctx: Context, { items, quoteId }: Selection, notes: string[]) {
  const data = partition(await versions(ctx));
  const files: Output[] = [];
  // Only keep the small totals, never all the workbooks and their line items at once.
  const totals = new Map<string, Awaited<ReturnType<typeof prepareEstimateVersionExport>>["totals"]>();
  const check = (v: Version) => assertEstimateVersionUnchanged({
    supabase: ctx.supabase, version: { ...v, tenant_id: ctx.tenantId },
  });
  // By version, the reason of what an unfinished quote leaves out. The inventory, read last, tells it from the notes.
  const incomplete = new Map<string, string>();
  async function unlessUnfinished<T>(v: Version, absent: string, read: () => Promise<T>) {
    try {
      return await read();
    } catch (error) {
      if (!isUnfinished(error)) throw error;
      incomplete.set(v.id, error.message);
      notes.push(`${labelOf(v)} · ${absent} : ${error.message}`);
      return null;
    }
  }
  const quotes: { id: string; label: string }[] = [];
  if (items.includes("quotes")) {
    const selected = data.current.filter(v => !quoteId || v.id === quoteId);
    if (quoteId && !selected.length) throw conflict("Devis indisponible. Actualisez la sélection.");
    if (!selected.length) notes.push("Aucun devis courant à détailler.");
    for (const v of selected) {
      const ref = v.project.estimate_reference || v.project.reference;
      const label = labelOf(v);
      const code = sanitizeFilenameSegment(ref || v.project.name, "affaire").slice(0, 60);
      const name = `Devis/${code}-V${v.version_number}-${v.id}`;
      quotes.push({ id: v.id, label });
      if (ctx.has("internal")) files.push({ name: name + ".xlsx", detail: label, read: () => unlessUnfinished(v, "Excel absent", async () => {
        const prepared = await prepareEstimateVersionExport(v.id);
        const bytes = new Uint8Array(await new Response(prepared.xlsx().stream).arrayBuffer());
        await check(v);
        totals.set(v.id, prepared.totals);
        return bytes;
      }) });
      if (!ctx.has("pdf")) continue;
      if (v.status !== "draft" && !v.seal_hash) {
        notes.push(label + " · Aucune copie PDF scellée.");
        continue;
      }
      const draft = v.status === "draft";
      files.push({ name: name + (draft ? "-brouillon.pdf" : ".pdf"),
        detail: label + (draft ? " · Aperçu du brouillon" : " · Copie vérifiée"),
        read: () => unlessUnfinished(v, "PDF absent", () => pdf(v)) });
    }
  }
  if (items.includes("summary")) {
    files.push(excel("Devis/Recapitulatif", "Une version courante par affaire, totaux par devise", async () => {
      const drafts = data.current.filter(v => v.status === "draft" && !totals.has(v.id));
      const remarks = new Map<string, string>();
      await mapWithConcurrency(drafts, 4, async v => {
        const prepared = await unlessUnfinished(v, "Montants absents du récapitulatif", () => prepareEstimateVersionExport(v.id));
        await check(v);
        if (prepared) totals.set(v.id, prepared.totals);
        else remarks.set(v.id, incomplete.get(v.id)!);
      });
      return summary(ctx, { ...data, current: data.current.map(v => ({ ...v, ...totals.get(v.id) })) }, remarks);
    }));
  }
  return { files, quotes, incomplete };
}
