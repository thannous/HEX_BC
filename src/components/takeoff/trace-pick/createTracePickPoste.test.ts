import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTracePickPoste } from "./createTracePickPoste";

const list = vi.hoisted(() => ({ read: vi.fn(), post: vi.fn() }));
vi.mock("@/components/takeoff/AddManualPosteDialog", () => ({ fetchItemListSnapshot: list.read }));
vi.mock("@/components/takeoff/TakeoffItemListActions", () => ({ postItemListCommand: list.post }));
vi.mock("@/lib/takeoff/manual-poste-client", () => ({ createManualPoste: vi.fn(), MANUAL_POSTE_UNANSWERED: "Sans réponse (fictif)." }));

// A fictional affaire's list: an older manual poste of the same name, under another intention.
const PROJECT = "e0000000-0000-4000-8000-000000000001";
const INTENT = "e1000000-0000-4000-8000-000000000001";
const NEW_ITEM = "d0000000-0000-4000-8000-000000000009";
const HOMONYM = { id: "d0000000-0000-4000-8000-000000000008", label: "Évacuation fictive", origin: { kind: "manual", intentId: "e1000000-0000-4000-8000-0000000000ff" } };
const created = { id: NEW_ITEM, label: "Évacuation fictive", origin: { kind: "manual", intentId: INTENT } };
const snapshot = (items: unknown[], revision = 3) => ({ canWrite: true, current: { revision, items } });
const input = { intentKey: INTENT, label: "Évacuation fictive", unit: "m", jobId: null };

beforeEach(() => {
  list.read.mockReset();
  list.post.mockReset().mockResolvedValue(null);
});

describe("createTracePickPoste on the list alone", () => {
  it("keeps the intention when the poste was accepted but not read back, and finds it on « Réessayer » without adding it again", async () => {
    list.read.mockResolvedValueOnce(snapshot([HOMONYM])).mockRejectedValueOnce(new Error("Réseau coupé (fictif)."));
    const first = await createTracePickPoste(PROJECT, { ...input, written: null });
    expect(first).toEqual({ ok: false, decided: false, written: "accepted", message: expect.stringContaining("il ne sera pas créé deux fois") });

    list.read.mockResolvedValueOnce(snapshot([HOMONYM, created], 4));
    expect(await createTracePickPoste(PROJECT, { ...input, written: "accepted" })).toEqual({ ok: true, itemId: NEW_ITEM, answered: false });
    expect(list.post).toHaveBeenCalledTimes(1);
  });

  it("never takes a poste of the same name for the one created", async () => {
    list.read.mockResolvedValueOnce(snapshot([])).mockResolvedValueOnce(snapshot([HOMONYM], 4));
    expect(await createTracePickPoste(PROJECT, { ...input, written: null }))
      .toMatchObject({ ok: false, decided: false, written: "accepted" });
    list.read.mockResolvedValueOnce(snapshot([HOMONYM], 4));
    expect(await createTracePickPoste(PROJECT, { ...input, written: "accepted" })).toMatchObject({ ok: false, written: "accepted" });
    expect(list.post).toHaveBeenCalledTimes(1);
  });

  it("sends again, under the same intention, a creation whose answer was lost and which the list does not hold", async () => {
    list.post.mockResolvedValueOnce({ kind: "unanswered", message: "Sans réponse (fictif)." });
    list.read.mockResolvedValueOnce(snapshot([HOMONYM]));
    expect(await createTracePickPoste(PROJECT, { ...input, written: null })).toMatchObject({ ok: false, decided: false, written: "unanswered" });
    list.read.mockResolvedValueOnce(snapshot([HOMONYM])).mockResolvedValueOnce(snapshot([HOMONYM, created], 4));
    expect(await createTracePickPoste(PROJECT, { ...input, written: "unanswered" })).toEqual({ ok: true, itemId: NEW_ITEM, answered: false });
    expect(list.post).toHaveBeenCalledTimes(2);
    expect(list.post.mock.calls.map((call) => (call[1] as { intent_key: string }).intent_key)).toEqual([INTENT, INTENT]);
  });

  it("finds a creation whose answer was lost but which was written, without sending it again", async () => {
    list.read.mockResolvedValueOnce(snapshot([HOMONYM, created], 4));
    expect(await createTracePickPoste(PROJECT, { ...input, written: "unanswered" })).toEqual({ ok: true, itemId: NEW_ITEM, answered: false });
    expect(list.post).not.toHaveBeenCalled();
  });
});
