import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadConsultation, synchronizer } from "./sync";
import { openWorkspace } from "./workspace";

const scope = "tenant/member/version";
const key = "estimate-consultation/v1/" + scope;
const empty = { work: null, revision: null };
const work = { names: "Fournisseur local", choices: {}, whole: [], batches: [], manual: [] };
const remote = { revision: "B", work: { ...work, names: "Autre appareil" } };
const fetchMock = vi.fn<typeof fetch>();
const reply = (data: unknown) => Response.json({ data });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it("récupère le compte sans cache et refuse une autre identité", async () => {
  fetchMock.mockResolvedValueOnce(reply({ scope, ...remote })).mockResolvedValueOnce(reply({ scope: "autre", ...remote }));
  expect(await loadConsultation("version", scope)).toEqual(remote);
  await expect(loadConsultation("version", scope)).rejects.toThrow();
  expect(fetchMock.mock.calls[0][1]?.cache).toBe("no-store");
});

it("transfère un ancien brouillon seulement sur demande", async () => {
  sessionStorage.setItem(key, JSON.stringify({ scope, work }));
  const sync = synchronizer("version", scope, empty, vi.fn());
  expect(sync.status).toBe("legacy");
  await sync.flush();
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(reply({ revision: "A" }));
  await sync.resolve(true);
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ scope, work, revision: null, supportsArticleLinks: true, supportsPrivateFields: true, supportsNetPrices: true, supportsSentMessages: true });
  expect(openWorkspace(scope)?.pending).toBe(false);
});

it("ne renvoie pas automatiquement un brouillon ancien qui ignore les données privées de la même révision", async () => {
  const recipient = { supplier: "Fictif", deadline: "", date: "", reference: "", articles: [] };
  const batch = { created: "v1", lines: [], currency: "EUR" as const, knownPostes: [], recipients: [recipient] };
  const localWork = { ...work, batches: [batch] };
  const current = { ...work, batches: [{ ...batch, recipients: [{ ...recipient, internalNote: "Note privée" }] }] };
  const copy = JSON.stringify({ scope, work: localWork, base: "A", pending: true });
  sessionStorage.setItem(key, copy);
  const sync = synchronizer("version", scope, { revision: "A", work: current }, vi.fn());
  expect(sync.status).toBe("conflict");
  expect(await sync.flush()).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(key)).toBe(copy);
  fetchMock.mockResolvedValueOnce(reply({ scope, revision: "A", work: current }));
  await sync.resolve(false);
  expect(openWorkspace(scope)?.initial).toEqual(current);
});

it("préserve la base en conflit après rechargement et exige un nouveau choix si le compte évolue encore", async () => {
  openWorkspace(scope)!.save(work, false, "A");
  const first = synchronizer("version", scope, remote, vi.fn());
  expect(first.status).toBe("conflict");
  first.change(work, false);
  const notify = vi.fn();
  const second = synchronizer("version", scope, remote, notify);
  expect(await second.flush()).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(reply({ ...remote, scope, revision: "C" }));
  await second.resolve(true);
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).revision).toBe("B");
  expect(notify).toHaveBeenLastCalledWith("conflict");
  fetchMock.mockResolvedValueOnce(reply({ ...remote, scope, revision: "C" }));
  await second.resolve(false);
  expect(openWorkspace(scope)?.initial).toEqual(remote.work);
});

it("sérialise les saisies rapides pendant une écriture, puis reprend après une coupure", async () => {
  const sync = synchronizer("version", scope, empty, vi.fn());
  fetchMock.mockResolvedValueOnce(reply({ revision: "A" })).mockRejectedValueOnce(new Error());
  sync.change(work, false);
  const saving = sync.flush();
  sync.change(remote.work, false);
  expect(await saving).toBe(false);
  expect(openWorkspace(scope)?.pending).toBe(true);
  expect(openWorkspace(scope)?.base).toBe("A");
  fetchMock.mockResolvedValueOnce(reply({ revision: "B" }));
  expect(await sync.flush()).toBe(true);
  expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toEqual({ scope, revision: "A", work: remote.work, supportsArticleLinks: true, supportsPrivateFields: true, supportsNetPrices: true, supportsSentMessages: true });
  expect(sync.unsaved()).toBe(false);
});

it("ne supprime pas la sauvegarde d’un autre onglet lors de la récupération d’une saisie", () => {
  openWorkspace(scope)!.save(work, false, "A");
  const other = JSON.stringify({ scope, work: remote.work, pending: true });
  localStorage.setItem(key, other);
  const local = openWorkspace(scope)!;
  expect(local.initial).toEqual(work);
  expect(local.save(work, false, "A")).toBe(true);
  expect(localStorage.getItem(key)).toBe(other);
});

it("reconnaît une réponse perdue même si JSONB réordonne les choix", async () => {
  const choice = { selected: true, basis: "A", amount: "80" };
  const sync = synchronizer("version", scope, empty, vi.fn());
  fetchMock.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(reply({ scope, revision: "B", work: { ...work, choices: { a: choice, z: choice } } }));
  sync.change({ ...work, choices: { z: choice, a: choice } }, false);
  expect(await sync.flush()).toBe(false);
  expect(await sync.flush()).toBe(true);
  expect(sync.unsaved()).toBe(false);
});

it("refuse la reprise d’un prix si un autre appareil a enregistré entre-temps", async () => {
  const notify = vi.fn();
  const sync = synchronizer("version", scope, { work, revision: "A" }, notify);
  fetchMock.mockResolvedValueOnce(reply({ scope, ...remote }));
  expect(await sync.verify()).toBe(false);
  expect(notify).toHaveBeenCalledWith("conflict");
});

it("abandonne la saisie de cet onglet si un autre a activé la persistance pendant le conflit", async () => {
  const sync = synchronizer("version", scope, empty, vi.fn());
  sync.change(work, false);
  const other = JSON.stringify({ scope, work: remote.work, pending: false, base: "B" });
  localStorage.setItem(key, other);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(reply({ scope, ...remote })).mockResolvedValueOnce(reply({ scope, ...remote }));
  expect(await sync.flush()).toBe(false);
  expect(await sync.resolve(false)).toEqual(remote);
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem(key)).toBe(other);
  expect(synchronizer("version", scope, remote, vi.fn()).status).toBe("saved");
});

it("ne recharge pas en effaçant une saisie plus récente de la même session", async () => {
  const sync = synchronizer("version", scope, empty, vi.fn());
  sync.change(work, false);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(reply({ scope, ...remote })).mockResolvedValueOnce(reply({ scope, ...remote }));
  expect(await sync.flush()).toBe(false);
  const recent = JSON.stringify({ scope, work: { ...work, names: "Saisie récente" }, pending: true });
  sessionStorage.setItem(key, recent);
  await expect(sync.resolve(false)).rejects.toThrow("Copie locale modifiée");
  expect(sessionStorage.getItem(key)).toBe(recent);
  expect(sync.unsaved()).toBe(true);
});

it("ne réécrit pas le lien article depuis une copie locale antérieure au rapprochement", async () => {
  const entry = { key: "a", title: "Coude", lot: "", unit: "u", quantity: 1 };
  const linked = { ...entry, catalogue: { id: crypto.randomUUID(), reference: "C1" } };
  sessionStorage.setItem(key, JSON.stringify({
    scope, base: "A", work: { ...work, manual: [entry] }, pending: true, supportsPrivateFields: true, supportsNetPrices: true,
  }));
  const sync = synchronizer("version", scope, { revision: "A", work: { ...work, manual: [linked] } }, vi.fn());
  expect(sync.status).toBe("conflict");
  await sync.flush();
  expect(fetchMock).not.toHaveBeenCalled();
});
