import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

import { createSupabaseFake, filterValue, servedRows } from "@/lib/takeoff/metre-m3.test-utils";
import type { TakeoffPageDecision } from "@/lib/takeoff/page-replacement-contracts";
import type { QuantityReduction } from "@/lib/takeoff/quantity-reductions";
import { evaluateTakeoffRulesForDestination } from "@/lib/takeoff/rules/recompute-server";
import { openSendDuplicates, orphanedSendDuplicates, sendCountedReadings, sendDuplicateScope, settledSendDuplicates,
  type SendDuplicateItem } from "@/lib/takeoff/send-duplicates";

// #1673: two sheets of a level draw the band where they meet, and each is read again (a new index of the level). Whatever
// the order of the readings and of the sends, the estimate counts the band once: the gesture is offered whenever the
// estimate would count it twice, and never when it already counts it once. Red before the fix: with the ticket's numbers
// (5 m and 3 m, 1 m shared, 7 m in all), each of the 70 orders ended at 8 m, for one plan file read again as for a new index.
// The controls are the real ones, on two registered sheets; the send is played as send-server.ts chains it. Fictional only.

const TENANT = "10000000-0000-4000-8000-000000000001";
const PROJECT = "20000000-0000-4000-8000-000000000001";
const DRAFT = "30000000-0000-4000-8000-000000000001";
const uuid = (prefix: string, n: number) => `${prefix}000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const anchors = { version: 1, texts: ["Bureau 101", "Salle de réunion", "Local technique", "Circulation C2", "Archives"]
  .map((text, index) => [text, 12 + index * 1.3, 4 + index * 0.9]),
lines: Array.from({ length: 30 }, (_, index) => [10, 2 + index * 0.7, 13 + (index % 5), 2 + index * 0.7]) };
const page = (zone: string, level: string | null) => ({ schema_version: 1, reading_version: 1, mode: "layers", size_pt: [1190, 842], rotate: 0,
  location: { zone, level, source: level ? "file_name" : null },
  scale: { status: "format", reason: null, denominator: 50, cartouche: null, format: { cartouche: null, page_mm: [420, 297], matches: null },
    cotes: [], calibration: null },
  legend: [], detection: null, groups: [], groups_total: 0, labels: null, surfaces: [] });

type Sheet = "Z1" | "Z2";
type Run = { from: number; to: number };
/** One reading of a sheet: its takeoff, with one run of the shared tube. */
type Reading = { sheet: Sheet; run: Run; level: string | null; drawn: boolean; network: string | null; job: string; item: string; plan: string; sent: boolean; quantity: number; is_excluded: boolean;
  quantity_reductions: QuantityReduction[] };
const TICKET: Record<Sheet, Run> = { Z1: { from: 6, to: 11 }, Z2: { from: 10, to: 13 } };
type EstimateLine = { id: string; sheet: Sheet; title: string; quantity: number; unit_code: string; description: null;
  source_job_id: string | null; source_metadata: unknown };
const RUN = "EF Inox 316L DN 22";

class Affaire {
  readings: Reading[] = [];
  estimate: EstimateLine[] = [];
  constructor(private readonly runs: Record<Sheet, Run> = TICKET, private readonly newIndex = false) {}

  read(sheet: Sheet, read: Partial<Pick<Reading, "run" | "level" | "drawn" | "network">> = {}) {
    const { run = this.runs[sheet], level = "R+1", drawn = true, network = "EF" } = read;
    const n = this.readings.length + 1;
    const index = this.readings.filter((reading) => reading.sheet === sheet).length;
    const reading: Reading = { sheet, run, level, drawn, network, job: uuid("40", n), item: uuid("50", n),
      plan: uuid("a0", (sheet === "Z1" ? 10 : 20) + (this.newIndex ? index : 0)), sent: false, quantity: run.to - run.from, is_excluded: false,
      quantity_reductions: [] };
    this.readings.push(reading);
    return reading;
  }

  last(sheet: Sheet) { return this.readings.filter((reading) => reading.sheet === sheet).at(-1); }
  total() { return this.estimate.reduce((sum, line) => sum + line.quantity, 0); }

  /** The page of this reading's sheet the estimate already holds, replaced by it. */
  decisions(reading: Reading): TakeoffPageDecision[] {
    const held = this.estimate.filter((line) => line.sheet === reading.sheet);
    return held.length === 0 ? [] : [{ document: { plan_file_id: reading.plan, content_hash: null, logical_document_id: null, file_name: null },
      source_page: 1, earlier_job_ids: held.map((line) => line.source_job_id!), decision: "replace", reason_code: null, note: null,
      lines: held.map((line) => ({ estimate_item_id: line.id, expected_updated_at: "2026-12-01T00:00:00Z",
        action: reading.is_excluded ? "remove" : "update", take: reading.is_excluded ? null : "new",
        item_ids: [(line.source_metadata as { takeoff_item_id: string }).takeoff_item_id] })),
      pairs: reading.is_excluded ? [] : held.map((line) => ({ takeoff_item_id: reading.item, estimate_item_id: line.id })) }];
  }

  async preview(own: Reading) {
    const decisions = this.decisions(own);
    const sent = own.is_excluded ? [] : [own.item];
    // The draft's takeoffs, and the last reading not sent yet of each other plan (read_takeoff_send_context).
    const waiting = (["Z1", "Z2"] as const).flatMap((sheet) => {
      const last = this.last(sheet);
      return sheet !== own.sheet && last && !last.sent ? [last] : [];
    });
    const jobs = this.readings.map((reading) => ({ id: reading.job, tenant_id: TENANT, project_id: PROJECT,
      status: reading.sent ? "applied" : "completed", estimate_version_id: reading.sent ? DRAFT : null,
      created_at: `2026-12-${String(this.readings.indexOf(reading) + 1).padStart(2, "0")}T09:00:00.000Z`,
      sources: [{ document_id: reading.plan, document_name: `${reading.sheet}.pdf`, kind: "plan", active: true,
        content_hash: reading.plan.replaceAll("-", "").padEnd(64, "0"), logical_document_id: `R+1 ${reading.sheet}` }] }));
    const ofJobs = (ids: unknown) => this.readings.filter((reading) => Array.isArray(ids) && ids.includes(reading.job));
    const answer = (data: unknown[]) => ({ data, error: null, count: data.length });
    const fake = createSupabaseFake({
      tables: {
        takeoff_jobs: (query) => servedRows(jobs, query),
        takeoff_version_links: (query) => servedRows([], query),
        takeoff_items: (query) => answer(ofJobs(filterValue(query, "job_id")).map((reading) => ({ id: reading.item, job_id: reading.job,
          designation: RUN, unit: "ml", quantity: reading.quantity, is_excluded: reading.is_excluded, exclusion_reason: null,
          updated_at: "2026-12-01T00:00:00Z", source_file_name: `${reading.sheet}.pdf`, source_page: 1, rule_results: [], rules_stale: true,
          rules_stale_at: "2026-12-01T00:00:00Z", rules_evaluated_at: null, quantity_entry_category: null, is_verified: false,
          quantity_reductions: reading.quantity_reductions,
          metadata: { rule_inputs: { version: 1, source: "vector", kind: "network", network: reading.network, material: "inox-316l", dn: "DN 22",
            non_observable: null, model_quantity: reading.run.to - reading.run.from } } }))),
        takeoff_vector_pages: (query) => answer(ofJobs(filterValue(query, "job_id")).map((reading) => ({ id: `page-${reading.job}`,
          job_id: reading.job, plan_file_id: reading.plan, source_file_name: `${reading.sheet}.pdf`, source_page: 1,
          reading: page(reading.sheet, reading.level), rule_anchors: anchors }))),
        takeoff_item_geometries: (query) => answer(ofJobs(filterValue(query, "job_id")).filter((reading) => reading.drawn).map((reading) => {
          const { from, to } = reading.run;
          return { takeoff_item_id: reading.item, job_id: reading.job, vector_page_id: `page-${reading.job}`, geometry: { schema_version: 1,
            kind: "network", network: "EF", material: "inox-316l", dn: 22, zone: reading.sheet, level: reading.level, groups: [],
            segments_m: [[from, 1, to, 1]], polygon_m: null, length_m: to - from, area_m2: null, transform: null } };
        })),
      },
      rpc: {
        takeoff_rule_job_stamp: () => ({ data: "job", error: null }),
        takeoff_send_peers_stamp: () => ({ data: "peers", error: null }),
        read_takeoff_rule_revision_inputs: () => ({ data: { stamp: "a".repeat(64), files: [], draft: null }, error: null }),
        read_takeoff_send_context: () => ({ data: { peers: waiting.map((reading) => ({ job_id: reading.job, stamp: "read" })), plans: [],
          stamps: { peers: "p", locations: "l" }, display: null }, error: null }),
      },
    });
    const evaluated = await evaluateTakeoffRulesForDestination({ tenantId: TENANT, projectId: PROJECT, jobId: own.job, destinationVersionId: DRAFT,
      counted: sendCountedReadings({ sent, estimateLines: this.estimate, decisions }), supabase: fake.client as never });
    const items: SendDuplicateItem[] = [{ id: own.item, designation: RUN, unit: "ml", quantity: own.quantity,
      updated_at: "2026-12-01T00:00:00Z", confidence: 0.9, evidence: "Plan", source_page: 1, is_verified: false, is_excluded: own.is_excluded,
      quantity_entry_category: null, metadata: {}, quantity_reductions: own.quantity_reductions, rule_results: evaluated.results.get(own.item) ?? [],
      rules_stale: false }];
    const scope = sendDuplicateScope({ jobId: own.job, sent, estimateLines: this.estimate, others: evaluated.others, decisions });
    return { overlap: evaluated.results.get(own.item)?.find((result) => result.rule === "zone_overlap"), superseded: [...evaluated.supersededJobs],
      open: openSendDuplicates(items, scope), settled: settledSendDuplicates(items, scope, evaluated.others),
      toCheck: orphanedSendDuplicates(evaluated.others, scope) };
  }

  /** « Compter une seule fois », when offered. */
  async settle(own: Reading) {
    const [open] = (await this.preview(own)).open;
    if (!open || open.target.reason !== "duplicate") return;
    own.quantity_reductions.push({ ...open.target, removed_mm: Math.round((own.quantity - (open.keeps ?? 0)) * 1000),
      at_send: open.keeps === null ? "set_aside" : "reduced" });
    if (open.keeps === null) own.is_excluded = true;
    else own.quantity = open.keeps;
  }

  /** « Rétablir ». */
  putBack(own: Reading) {
    own.quantity_reductions = [];
    own.is_excluded = false;
    own.quantity = own.run.to - own.run.from;
  }

  /** Settles and sends, once what the gesture took for a line the estimate no longer counts is put back. */
  async send(own: Reading) {
    if ((await this.preview(own)).settled.some((line) => !line.counted)) this.putBack(own);
    await this.settle(own);
    expect((await this.preview(own)).settled.every((line) => line.counted)).toBe(true);
    this.estimate = this.estimate.filter((line) => line.sheet !== own.sheet);
    if (!own.is_excluded) this.estimate.push({ id: uuid("60", this.readings.indexOf(own) + 1), sheet: own.sheet, title: RUN, quantity: own.quantity,
      unit_code: "m", description: null, source_job_id: own.job, source_metadata: { takeoff_item_id: own.item } });
    own.sent = true;
  }
}

/** Every order of two readings of each sheet, each sent before its sheet is read again. */
function orders(left: number, right: number): Sheet[][] {
  if (left === 0 && right === 0) return [[]];
  return [...(left > 0 ? orders(left - 1, right).map((rest): Sheet[] => ["Z1", ...rest]) : []),
    ...(right > 0 ? orders(left, right - 1).map((rest): Sheet[] => ["Z2", ...rest]) : [])];
}

describe("a sheet read again, whatever the order of the readings and of the sends", () => {
  it.each([
    { name: "the ticket's band, the plan file read again", runs: TICKET, newIndex: false, total: 7 },
    { name: "the ticket's band, a new index of each sheet", runs: TICKET, newIndex: true, total: 7 },
    { name: "a run one sheet draws whole", runs: { Z1: { from: 6, to: 11 }, Z2: { from: 8, to: 11 } }, newIndex: false, total: 5 },
  ])("counts the band once: $name", async ({ runs, newIndex, total }) => {
    const wrong: string[] = [];
    const all = orders(4, 4);
    for (const order of all) {
      const affaire = new Affaire(runs, newIndex);
      const steps: string[] = [];
      const sent = new Set<Sheet>();
      let right = true;
      for (const sheet of order) {
        const last = affaire.last(sheet);
        if (!last || last.sent) {
          affaire.read(sheet);
          steps.push(`${sheet} read`);
          continue;
        }
        await affaire.send(last);
        sent.add(sheet);
        steps.push(`${sheet} sent: ${affaire.total()}`);
        right &&= sent.size < 2 || affaire.total() === total;
      }
      if (!right) wrong.push(steps.join(", "));
    }
    expect(all).toHaveLength(70);
    expect(wrong).toEqual([]);
  });

  it("asks to put back what was taken for a reading replaced since, names it, then takes it for the new one", async () => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1"));
    const second = affaire.read("Z2");
    await affaire.settle(second);
    expect(second.quantity).toBe(2);
    await affaire.send(affaire.read("Z1"));
    expect((await affaire.preview(second)).settled).toMatchObject([{ counted: false, restores: 3, other: "« EF Inox 316L DN 22 » (Z1)" }]);
    affaire.putBack(second);
    expect((await affaire.preview(second)).open).toMatchObject([{ keeps: 2, target: { partner_item_id: affaire.last("Z1")?.item } }]);
    await affaire.send(second);
    expect(affaire.total()).toBe(7);
  });

  it("compares a sheet with the reading the estimate counts, not with one still to send", async () => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1"));
    const again = affaire.read("Z1");
    const preview = await affaire.preview(affaire.read("Z2"));
    expect(preview.overlap?.details?.partners?.map((partner) => partner.job_id)).toEqual([affaire.readings[0].job]);
    expect(preview.superseded).toEqual([again.job]);
    expect(preview.open).toMatchObject([{ keeps: 2 }]);
  });

  it("keeps comparing a sheet read once and not sent yet, and takes nothing for it", async () => {
    const affaire = new Affaire();
    const first = affaire.read("Z1");
    const preview = await affaire.preview(affaire.read("Z2"));
    expect(preview.overlap).toMatchObject({ status: "fail", code: "ZONE_OVERLAP_DUPLICATE", details: { partners: [{ job_id: first.job }] } });
    expect([preview.superseded, preview.open]).toEqual([[], []]);
  });

  /** The duplicate shown, and nothing offered. */
  async function expectShown(affaire: Affaire) {
    const preview = await affaire.preview(affaire.read("Z2"));
    expect(preview.overlap).toMatchObject({ status: "fail", code: "ZONE_OVERLAP_DUPLICATE" });
    expect(preview.open).toEqual([]);
  }

  it("keeps the duplicate shown when the line of a sheet nobody read again left the estimate", async () => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1"));
    affaire.estimate = [];
    await expectShown(affaire);
  });

  // Review of #1677, red on 35a60ed: the controls compare no run without a level, a drawing or a network. The reading the
  // estimate counts says nothing of the band then, and dropping the other one hid that it is counted twice.
  it.each([
    ["its level", { level: null }],
    ["another level", { level: "R+2" }],
    ["no drawing of the run", { drawn: false }],
    ["no network", { network: null }],
  ])("keeps the duplicate shown by the first reading when the one counted gives %s", async (_name, unread) => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1"));
    await affaire.send(affaire.read("Z1", unread));
    await expectShown(affaire);
  });

  it("keeps the duplicate shown by a reading still to send when the one counted has no level", async () => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1", { level: null }));
    affaire.read("Z1");
    await expectShown(affaire);
  });

  // A pasted line names no source: only its name says that the first reading may still be counted.
  it("keeps the first reading compared while the estimate holds a pasted line of its name", async () => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1"));
    const [pasted] = affaire.estimate;
    await affaire.send(affaire.read("Z1"));
    affaire.estimate.push({ ...pasted, source_job_id: null, source_metadata: null });
    await expectShown(affaire);
  });

  it("compares both readings the estimate counts, when the first one was kept", async () => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1"));
    const [kept] = affaire.estimate;
    await affaire.send(affaire.read("Z1"));
    affaire.estimate.push(kept);
    const preview = await affaire.preview(affaire.read("Z2"));
    expect(preview.overlap).toMatchObject({ code: "ZONE_OVERLAP_DUPLICATE", details: { group_size: 3 } });
    expect(preview.open).toEqual([]);
  });

  it("names the line that gave way once the new reading no longer draws the band", async () => {
    const affaire = new Affaire();
    await affaire.send(affaire.read("Z1"));
    const second = affaire.read("Z2");
    await affaire.send(second);
    expect(affaire.total()).toBe(7);
    expect((await affaire.preview(affaire.read("Z1"))).toCheck).toEqual([]);
    expect((await affaire.preview(affaire.read("Z1", { run: { from: 6, to: 9 } }))).toCheck)
      .toMatchObject([{ item_id: second.item, length: 1, other: "« EF Inox 316L DN 22 » (Z1)" }]);
  });
});
