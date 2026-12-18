import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import { createFormulaStore } from "./EstimateFormulas";

const item = { id: "row", quantity: 6, h_mo_per_unit: 0.3333, unit_price_ht_cents: 600 } as EditorEstimateItem;
const key = "est-formulas:v1:company:owner:one";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Calculs conservés sur ce navigateur", () => {
  it("sépare les versions, les champs et les devises et vérifie la valeur enregistrée", () => {
    const store = createFormulaStore(key, "EUR", vi.fn());
    store.write([
      { id: item.id, field: "quantity", text: "=2*3" },
      { id: item.id, field: "unit_price_ht_cents", text: "=2+4" },
      { id: item.id, field: "h_mo_per_unit", text: "=1/3" },
    ]);
    const reopen = createFormulaStore(key, "EUR", vi.fn());
    expect(reopen.lookup(item, "quantity")).toBe("=2*3");
    expect(reopen.lookup(item, "unit_price_ht_cents")).toBe("=2+4");
    expect(reopen.lookup(item, "h_mo_per_unit")).toBe("=1/3");
    expect(reopen.lookup({ ...item, quantity: 7 }, "quantity")).toBeNull();
    expect(createFormulaStore(key, "USD", vi.fn()).lookup(item, "unit_price_ht_cents")).toBeNull();
    expect(createFormulaStore(key + "-new", "EUR", vi.fn()).lookup(item, "quantity")).toBeNull();
    reopen.write([{ id: item.id, field: "quantity", text: "6" }]);
    expect(createFormulaStore(key, "EUR", vi.fn()).lookup(item, "quantity")).toBeNull();
  });

  it("isole le PU imposé du PR FO même si leurs valeurs sont identiques", () => {
    const store = createFormulaStore(key, "EUR", vi.fn());
    store.write([{ id: item.id, field: "imposed_pu_ht_cents", text: "=4+2" }]);
    const priced = { ...item, imposed_pu_ht_cents: 600 };
    expect(store.lookup(priced, "imposed_pu_ht_cents")).toBe("=4+2");
    expect(store.lookup(priced, "unit_price_ht_cents")).toBeNull();
    expect(store.lookup(item, "imposed_pu_ht_cents")).toBeNull();
    expect(createFormulaStore(key, "USD", vi.fn()).lookup(priced, "imposed_pu_ht_cents")).toBeNull();
  });

  it("suit le passage d’une ligne temporaire à son identifiant définitif", () => {
    const store = createFormulaStore(key, "EUR", vi.fn());
    store.write([{ id: "tmp:1", field: "quantity", text: "=3*2" }]);
    store.resolveTemporaryIds([{ ...item, _clientKey: "tmp:1" }]);
    expect(store.lookup(item, "quantity")).toBe("=3*2");
    expect(store.lookup({ ...item, id: "tmp:1" }, "quantity")).toBeNull();
  });

  it("ne rejoue pas une entrée corrompue et garde une formule en mémoire si le navigateur refuse son écriture", () => {
    localStorage.setItem(key, '{');
    const warn = vi.fn();
    const store = createFormulaStore(key, "EUR", warn);
    expect(store.lookup(item, "quantity")).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    store.write([{ id: item.id, field: "quantity", text: "=3*2" }]);
    expect(store.lookup(item, "quantity")).toBe("=3*2");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("masque la formule effacée dans un autre onglet", () => {
    const store = createFormulaStore(key, "EUR", vi.fn());
    const stop = store.observe();
    try {
      store.write([{ id: item.id, field: "quantity", text: "=3*2" }]);
      localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent("storage", { key }));
      expect(store.lookup(item, "quantity")).toBeNull();
    } finally { stop?.(); }
  });
});
