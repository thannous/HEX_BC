import { describe, expect, it } from "vitest";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";
import { estimateEditorItemSchema, parseEstimateEditorData } from "./editor-read-contracts";
import { acceptsEditorColumns, EDITOR_COLUMNS_MEDIA_TYPE, packEditorItems, parseEditorItemColumns } from "./editor-item-columns";

function sample(n = 128) {
  const snapshot = createEstimateEditorResponseFixture();
  const items = Array.from({ length: n }, (_, i) => ({
    ...snapshot.items[0],
    id: `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`,
    title: "Cuivre <EF> Ø 20 " + i,
    position: i + 1,
    quantity: i % 2 ? 0 : null,
    source_metadata: i % 3 ? { sheet: "Bâtiment", row: i } : ["A", i],
  }));
  return { ...snapshot, items };
}

describe("compact editor items", () => {
  it("honours explicit media preferences and keeps ordinary JSON for wildcard requests", () => {
    expect(acceptsEditorColumns(EDITOR_COLUMNS_MEDIA_TYPE + ";q=1, application/json;q=0")).toBe(true);
    expect(acceptsEditorColumns(EDITOR_COLUMNS_MEDIA_TYPE + ";q=0.1, application/json")).toBe(false);
    expect(acceptsEditorColumns(EDITOR_COLUMNS_MEDIA_TYPE + ";q=0.000, */*")).toBe(false);
    expect(acceptsEditorColumns("*/*")).toBe(false);
    expect(acceptsEditorColumns(EDITOR_COLUMNS_MEDIA_TYPE + ";q=0.1, */*;q=1")).toBe(false);
    expect(acceptsEditorColumns(EDITOR_COLUMNS_MEDIA_TYPE + ";q=0.1, application/*")).toBe(false);
    expect(acceptsEditorColumns(EDITOR_COLUMNS_MEDIA_TYPE + ";q=0.1, application/*;q=0, */*")).toBe(true);
    expect(acceptsEditorColumns(EDITOR_COLUMNS_MEDIA_TYPE + ";q=0.1, application/json;q=0, application/*")).toBe(true);
  });

  it("preserves order, null, zero, nested metadata, future fields and the entire validated snapshot", () => {
    const data = sample();
    const items = data.items.map((row) => ({ ...row, future: false, extra: [1, [2]], unused: undefined }));
    const encoded = packEditorItems(items)!;
    expect(encoded.fields.tenant_id).toBe(items[0].tenant_id);
    expect(encoded.fields.future).toBe(false);
    expect(encoded.fields.unused).toBeUndefined();
    expect(encoded.fields.id).toEqual(items.map((item) => item.id));
    const wire = JSON.parse(JSON.stringify(encoded));
    expect(parseEditorItemColumns(wire, estimateEditorItemSchema)).toEqual(items.map((item) => estimateEditorItemSchema.parse(item)));
    const version = data.version.id;
    expect(parseEstimateEditorData({ data: { ...data, items: wire } }, version))
      .toEqual(parseEstimateEditorData({ ...data, items: JSON.parse(JSON.stringify(items)) }, version));
    expect(JSON.stringify(encoded).length).toBeLessThan(JSON.stringify(items).length / 2);
    expect(items[0].source_metadata).toEqual(["A", 0]);
  });

  it("indexes repeated provenance without sharing mutable data in the editor", () => {
    const data = sample();
    const truth = {
      source: { kind: "manual", label: "Saisie", detail: null },
      qtyStatus: { code: "to_confirm", label: "À confirmer", detail: null },
      confidence: { label: "faible", score: 0, detail: "Écart à examiner" }, needsReview: true,
    };
    const items = data.items.map((row, i) => ({ ...row, line_truth: i === 0 ? null : truth }));
    const encoded = packEditorItems(items)!;
    expect(encoded.dictionaries?.line_truth).toEqual([null, truth]);
    expect(encoded.fields.line_truth).toEqual([0, ...Array(127).fill(1)]);
    const packet = JSON.parse(JSON.stringify(encoded));
    const decoded = parseEstimateEditorData({ ...data, items: packet }, data.version.id);
    expect(decoded).toEqual(parseEstimateEditorData({ ...data, items }, data.version.id));
    decoded.items[1].line_truth!.qtyStatus.label = "Modifiée";
    expect(decoded.items[2].line_truth!.qtyStatus.label).toBe("À confirmer");
    expect(packet.dictionaries.line_truth[1].qtyStatus.label).toBe("À confirmer");

    const invalid = [
      ...[[null], [null, { ...truth, needsReview: "non" }], Array(65).fill(truth), [],
        [null, { ...truth, source: { ...truth.source, label: "x".repeat(1025) } }],
      ].map((line_truth) => ({ ...packet, dictionaries: { line_truth } })),
      ...[-1, 0.5, "1", null].map((index) => ({
        ...packet, fields: { ...packet.fields, line_truth: [...packet.fields.line_truth.slice(0, -1), index] },
      })),
    ];
    for (const bad of invalid) {
      expect(() => parseEstimateEditorData({ ...data, items: bad }, data.version.id))
        .toThrow("Les données du chiffrage sont invalides");
    }
    const varied = items.map((item, i) => ({ ...item, line_truth: { ...truth, source: { ...truth.source, label: String(i) } } }));
    const full = packEditorItems(varied)!;
    expect(full.dictionaries?.line_truth).toBeUndefined();
    expect(full.fields.line_truth).toEqual(varied.map((item) => item.line_truth));
  });

  it("uses only declared dictionaries, validates their values and checks even the last index", () => {
    const data = sample();
    const dates = ["2026-03-08T01:23:00Z", "2026-03-08T01:23:00.001Z"];
    const items = data.items.map((row, i) => ({
      ...row, created_at: dates[i % 2], parent_id: i % 2 ? data.items[0].id : null,
    }));
    const encoded = packEditorItems(items)!;
    expect(encoded.dictionaries?.created_at).toEqual(dates);
    expect(encoded.dictionaries?.parent_id).toEqual([null, items[0].id]);
    const parse = (input: unknown) => parseEstimateEditorData({ ...data, items: input }, data.version.id);
    expect(parse(encoded)).toEqual(parse(items));
    const withTables = (patch: Record<string, unknown>) => ({ ...encoded, dictionaries: { ...encoded.dictionaries, ...patch } });
    const withFields = (patch: Record<string, unknown>) => ({ ...encoded, fields: { ...encoded.fields, ...patch } });
    for (const bad of [
      withTables({ created_at: [dates[0], "invalid"] }), withTables({ created_at: [dates[0], null] }),
      withTables({ id: [items[0].id] }), withTables({ created_at: [] }), withTables({ parent_id: [null, "unknown"] }),
      withTables({ source_metadata: ["x"] }), withTables({ pricing_status: ["not_an_item"] }),
      withTables({ created_at: Array(193).fill(dates[0]) }), withFields({ created_at: 0 }),
      ...[-1, 2, 0.1, null, "0"].map((n) => withFields({ created_at: [...Array(127).fill(0), n] })),
    ]) expect(() => parse(bad)).toThrow("Les données du chiffrage sont invalides");
  });

  it("enforces the same schema and transformations on every field of a later row", () => {
    const data = sample();
    // Any new cross-field validation belongs on the full response, where it
    // also runs for the compact transport. All item fields here are independent.
    expect(estimateEditorItemSchema.def.checks ?? []).toHaveLength(0);
    const parse = (items: unknown) => parseEstimateEditorData({ ...data, items }, data.version.id);
    const base = estimateEditorItemSchema.parse(data.items[0]);
    for (const key of Object.keys(estimateEditorItemSchema.shape)) {
      const items = data.items.map((row, i) => ({
        ...base, ...row, [key]: i === 127 ? { invalid: key } : (row as Record<string, unknown>)[key] ?? base[key] ?? null,
      }));
      const packet = packEditorItems(items)!;
      expect(packet, key).not.toBeNull();
      const ordinary = estimateEditorItemSchema.safeParse(items[127]);
      if (ordinary.success && estimateEditorItemSchema.safeParse(items[0]).success) {
        expect(parse(packet).items[127], key).toEqual(ordinary.data);
      } else {
        expect(() => parse(packet), key).toThrow("Les données du chiffrage sont invalides");
      }
    }
  });

  it("bounds the number of cells, shares only small scalars and leaves heterogeneous rows alone", () => {
    const items = sample().items;
    expect(packEditorItems(items.slice(1))).toBeNull();
    expect(packEditorItems(Array.from({ length: 10_001 }, () => items[0]))).toBeNull();
    expect(packEditorItems([{ ...items[0], note: null }, ...items.slice(1)])).toBeNull();
    expect(packEditorItems([{ ...items[0], description: undefined }, ...items.slice(1)])).toBeNull();
    expect(packEditorItems(items.map((r) => ({ ...r, constructor: "x" })))).toBeNull();
    const long = "x".repeat(257);
    const packet = packEditorItems(items.map((r) => ({ ...r, long, source_metadata: {} })))!;
    expect(packet.fields.long).toHaveLength(items.length);
    expect(packet.fields.source_metadata).toHaveLength(items.length);
  });

  it("rejects a short invalid packet without allocating one incomplete row per ID", () => {
    const packet = { layout: "columns-v1", count: 10_000, fields: { id: Array(10_000).fill(null) } };
    expect(parseEditorItemColumns(packet, estimateEditorItemSchema)).toBeNull();
    const valid = packEditorItems(sample().items)!;
    const broken = { ...valid, fields: { ...valid.fields, id: [...(valid.fields.id as string[]).slice(0, -1), null] } };
    expect(parseEditorItemColumns(broken, estimateEditorItemSchema)).toBeNull();
  });

  it("fails closed on malformed columns and still rejects foreign or duplicate rows", () => {
    const data = sample();
    const packet = packEditorItems(data.items)!;
    const columns = (fields: Record<string, unknown>) => ({ ...packet, fields: { ...packet.fields, ...fields } });
    const ids = data.items.map(({ id }) => id);
    const invalid = [
      { ...packet, count: 10_001 }, { ...packet, count: 129 }, { ...packet, count: 127 },
      { ...packet, count: 128.5 }, { ...packet, layout: "unknown" }, { ...packet, fields: null },
      { ...packet, fields: { id: ids } }, columns({ id: ids[0] }), columns({ id: ids.slice(1) }),
      columns({ quantity: [null] }), columns({ id: ids.map(() => ids[0]) }),
      columns({ version_id: data.version.project_id }), columns({ tenant_id: data.version.project_id }),
      columns({ title: "x".repeat(257) }), columns({ source_metadata: {} }),
      columns({ constructor: null }), columns({ prototype: null }), columns({ ["__proto__"]: null }),
      columns(Object.fromEntries(ids.map((_, i) => ["key" + i, 0]))),
    ];
    for (const items of invalid) {
      expect(() => parseEstimateEditorData({ ...data, items }, data.version.id))
        .toThrow("Les données du chiffrage sont invalides");
    }
  });
});
