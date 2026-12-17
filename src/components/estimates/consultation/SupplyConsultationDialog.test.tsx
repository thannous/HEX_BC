import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectSupplies, type Item } from "@/lib/estimates/consultation/needs";
import { readAcceptedConsultation, readSupplyConsultation } from "@/lib/estimates/consultation/read";
import { createBatch, manualNeed, toDraftLine } from "@/lib/estimates/consultation/drafts";
import { ConsultationPage } from "./ConsultationPage";
import { siteFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import SupplyConsultationDialog from "./SupplyConsultationDialog";
import { openWorkspace } from "./workspace";

vi.mock("@/lib/estimates/consultation/read", () => ({ readSupplyConsultation: vi.fn(), readAcceptedConsultation: vi.fn() }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ tenantId: "entreprise", profile: { id: "membre" } }) }));

const item = { id: "ligne", version_id: "version", title: "Coude DN 20", unit_code: "u", unit_price_ht_cents: 510,
  pricing_status: "priced", line_nature: "supply_only", item_type: "line", quantity: 3, source_metadata: {} } as Item;
const snapshot = (line: Item) => {
  const options = { currency: "EUR", today: "2026-12-13" } as const;
  return { maxOperations: 100, scope: "entreprise/membre/version", note: "", ...options,
    groups: collectSupplies([line], [], { ...options, tariffs: new Map(), references: new Map(), staleDays: 90 }) };
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 14, 0, 30));
  let record = { scope: "entreprise/membre/version", revision: null as string | null, work: null };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const update = JSON.parse(String(init.body));
      if (record.revision !== update.revision) return new Response(null, { status: 409 });
      record = { ...update, revision: crypto.randomUUID() };
    }
    return Response.json({ data: record });
  }));
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.mocked(readSupplyConsultation).mockReset().mockResolvedValue(snapshot(item));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("garde les décisions dans l’onglet, puis sur demande dans le profil, sans écraser celles d’une autre fenêtre", () => {
  const scope = "tenant/member/version";
  const first = openWorkspace(scope)!;
  const work = { ...first.initial, choices: { tube: { selected: true, amount: "85", basis: "A" } } };
  expect(first.save(work, false)).toBe(true);
  expect(localStorage.length).toBe(0);
  expect(openWorkspace(scope)?.initial).toEqual(work);
  const second = openWorkspace(scope)!;
  expect(first.save(work, true)).toBe(true);
  expect(sessionStorage.length).toBe(0);
  expect(second.unchanged()).toBe(false);
  expect(second.save(first.initial, true)).toBe(false);
  expect(openWorkspace(scope)?.initial).toEqual(work);
  for (const other of ["tenant/other/version", "other/member/version", "tenant/member/other"]) {
    expect(openWorkspace(other)?.initial.choices).toEqual({});
  }
  expect(first.save(work, false)).toBe(true);
  expect(localStorage.length).toBe(0);
  expect(openWorkspace(scope)?.initial).toEqual(work);
});

it("valide la réponse et l’offre selon le jour du chiffreur même si le catalogue est encore au 13", async () => {
  const user = userEvent.setup();
  render(<SupplyConsultationDialog versionId="version" items={[item]} numbers={{}} onPatchItem={vi.fn()} onClose={vi.fn()} />);
  await user.type(await screen.findByLabelText(/Fournisseurs séparés/), "Fictif");
  const deadline = screen.getByLabelText("Réponse souhaitée");
  await user.click(screen.getByRole("button", { name: /Revoir la sélection/ }));
  const validate = screen.getByRole("button", { name: /Valider les quantités/ });
  expect(deadline).toHaveAttribute("min", "2026-12-14");
  await user.type(deadline, "2026-12-13");
  expect(validate).toBeDisabled();
  await user.clear(deadline);
  await user.type(deadline, "2026-12-14");
  await user.click(validate);
  await user.click(await screen.findByRole("button", { name: "Réponses et comparaison" }));
  const date = await screen.findByLabelText("Date de l’offre de Fictif");
  expect(date).toHaveAttribute("max", "2026-12-14");
  await user.type(screen.getByLabelText("Prix HT de Coude DN 20 chez Fictif"), "4,25");
  const check = screen.getByRole("button", { name: /Vérifier la reprise/ });
  await user.type(date, "2026-12-15");
  expect(check).toBeDisabled();
  await user.clear(date);
  await user.type(date, "2026-12-14");
  expect(check).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Brouillons" }));
  const copy = screen.getByRole("button", { name: "Copier le brouillon" });
  const write = vi.spyOn(navigator.clipboard, "writeText");
  vi.setSystemTime(new Date(2026, 11, 15, 0, 1));
  await user.click(copy);
  expect(await screen.findByText(/Le jour a changé/)).toBeVisible();
  expect(write).not.toHaveBeenCalled();
  expect(copy).toBeDisabled();
  write.mockRestore();
});

it("relit le coût chantier du jour sans l’annoncer comme futur après minuit", async () => {
  const saved = { ...item, fo_price_origin: siteFoPriceOrigin({
    supplier: "Fictif", offerDate: "2026-12-14", transportIncluded: null,
  }) };
  vi.mocked(readSupplyConsultation).mockResolvedValue(snapshot(saved));
  const user = userEvent.setup();
  render(<SupplyConsultationDialog versionId="version" items={[saved]} numbers={{}} onPatchItem={vi.fn()} onClose={vi.fn()} />);
  await user.click(await screen.findByText("Sources et conditions d’achat"));
  expect(screen.getByText(/14\/12\/2026/)).toBeVisible();
  expect(screen.queryAllByText(/Date future/)).toHaveLength(0);
});

it("ouvre les besoins de la revue sans écraser les quantités des autres postes et lève le filtre sur demande", async () => {
  const user = userEvent.setup(), patch = vi.fn();
  const other = { ...item, id: "autre", title: "Vanne DN 15", quantity: 8 };
  const data = snapshot(item);
  vi.mocked(readSupplyConsultation).mockResolvedValue({ ...data, groups: [...data.groups, ...snapshot(other).groups] });
  render(<SupplyConsultationDialog versionId="version" reviewLines={[item.id]}
    items={[item, other]} numbers={{}} onPatchItem={patch} onClose={vi.fn()} />);
  expect(await screen.findByRole("article", { name: item.title })).toBeVisible();
  expect(screen.queryByRole("article", { name: other.title })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Décocher les résultats" }));
  expect(screen.getByText(/Hors filtre · 1 sélection/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Revoir tous les besoins" }));
  expect(screen.getByLabelText("Inclure " + other.title)).toBeChecked();
  expect(screen.getByLabelText("Quantité à consulter pour " + other.title)).toHaveValue("8");
  expect(screen.getByLabelText("Inclure " + item.title)).not.toBeChecked();
  expect(patch).not.toHaveBeenCalled();
});

async function prepare() {
  const user = userEvent.setup();
  const patch = vi.fn(), close = vi.fn();
  const view = render(<SupplyConsultationDialog versionId="version" items={[item]} numbers={{}} onPatchItem={patch} onClose={close} />);
  await user.type(await screen.findByLabelText(/Fournisseurs séparés/), "Fictif");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-20");
  await user.click(screen.getByRole("button", { name: /Revoir la sélection/ }));
  await user.click(screen.getByRole("button", { name: /Valider les quantités/ }));
  expect(await screen.findByTestId("supply-consultation-preview")).toHaveTextContent("3 u");
  await user.click(screen.getByRole("button", { name: "Réponses et comparaison" }));
  await user.type(screen.getByLabelText("Date de l’offre de Fictif"), "2026-12-02");
  await user.type(screen.getByLabelText("Prix HT de Coude DN 20 chez Fictif"), "4,25");
  const check = () => user.click(screen.getByRole("button", { name: /Vérifier la reprise/ }));
  await check();
  await screen.findByRole("dialog", { name: "Coût chantier" });
  return { user, check, patch, close, view };
}

it("garde le prix interne, attend la confirmation et reprend uniquement le coût de la ligne", async () => {
  const { patch, user, check } = await prepare();

  await user.click(screen.getByRole("button", { name: "Annuler" }));
  expect(patch).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Brouillons" }));
  expect(screen.getByTestId("supply-consultation-preview")).not.toHaveTextContent(/4,25|5,10|Fictif/);
  await user.click(screen.getByRole("button", { name: "Réponses et comparaison" }));
  await check();
  await user.click(await screen.findByRole("button", { name: "Enregistrer le coût chantier" }));
  await waitFor(() => expect(patch).toHaveBeenCalledExactlyOnceWith("ligne", { unit_price_ht_cents: 425,
    selected_supplier_price_id: null, fo_price_origin: expect.objectContaining({ kind: "site",
      site: expect.objectContaining({ supplier: "Fictif", offer_date: "2026-12-02" }) }) }, { persist: true }));
});

it("refuse la reprise si la ligne change après l’ouverture de la confirmation", async () => {
  const { patch, user } = await prepare();
  vi.mocked(readSupplyConsultation).mockResolvedValue(snapshot({ ...item, quantity: 6 }));
  await user.click(screen.getByRole("button", { name: "Enregistrer le coût chantier" }));
  await screen.findByText("Consultation à actualiser");
  expect(patch).not.toHaveBeenCalled();
});

it("conserve le destinataire et la date avant préparation et impose le choix DPGF", async () => {
  const user = userEvent.setup();
  const dpgf = { ...item, source_provider: "dpgf" } as Item;
  vi.mocked(readSupplyConsultation).mockResolvedValue(snapshot(dpgf));
  const open = () => render(<SupplyConsultationDialog versionId="version" items={[dpgf]} numbers={{}} onPatchItem={vi.fn()} onClose={vi.fn()} />);
  const view = open();
  await user.type(await screen.findByLabelText(/Fournisseurs séparés/), "Fictif");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-20");
  view.unmount();
  open();
  expect(await screen.findByLabelText(/Fournisseurs séparés/)).toHaveValue("Fictif");
  expect(screen.getByLabelText("Réponse souhaitée")).toHaveValue("2026-12-20");
  await user.click(screen.getByRole("button", { name: /Revoir la sélection/ }));
  const validate = screen.getByRole("button", { name: /Valider les quantités/ });
  expect(validate).toBeDisabled();
  await user.click(screen.getByLabelText(/Consulter avant métré/));
  await user.click(validate);
  await user.click(await screen.findByRole("button", { name: "Réponses et comparaison" }));
  await user.type(screen.getByLabelText("Date de l’offre de Fictif"), "2026-12-02");
  await user.type(screen.getByLabelText("Prix HT de Coude DN 20 chez Fictif"), "4,25");
  expect(screen.getByRole("button", { name: /Vérifier la reprise/ })).toBeDisabled();
});

it("borne la sélection groupée au filtre de prix, montre la sélection cachée et permet de la retirer", async () => {
  const user = userEvent.setup();
  render(<SupplyConsultationDialog versionId="version" items={[item]} numbers={{}} onPatchItem={vi.fn()} onClose={vi.fn()} />);
  const filter = await screen.findByLabelText("Prix d’achat");
  await user.selectOptions(filter, "current");
  await user.click(screen.getByRole("button", { name: "Décocher les résultats" }));
  expect(screen.getByText(/Hors filtre/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Revoir tous les besoins" }));
  expect(screen.getByLabelText("Inclure Coude DN 20")).toBeChecked();
  await user.selectOptions(filter, "current");
  await user.click(screen.getByRole("checkbox", { name: /Coude DN 20/ }));
  expect(screen.queryByText(/Hors filtre/)).toBeNull();
});

it("sépare les familles et restaure la préparation inachevée à la réouverture de l’affaire", async () => {
  const user = userEvent.setup();
  const open = () => render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  const page = open();
  await user.type(await screen.findByLabelText("Nom de la consultation"), "Eau froide");
  await user.type(screen.getByLabelText(/Fournisseurs séparés/), "Atelier A");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-20");
  await user.click(screen.getByRole("button", { name: /Revoir la sélection/ }));
  await user.click(screen.getByRole("button", { name: /Valider les quantités/ }));
  await user.type(await screen.findByLabelText("Objet du mail"), "Robinetterie");
  await user.click(screen.getByRole("button", { name: "Nouvelle consultation" }));
  expect(screen.getByLabelText("Inclure Coude DN 20")).not.toBeChecked();
  await user.type(screen.getByLabelText("Nom de la consultation"), "Eau chaude");
  await user.type(screen.getByLabelText(/Fournisseurs séparés/), "Atelier B");
  await user.click(screen.getByRole("button", { name: "Relire les sources" }));
  await screen.findByText("Sources à jour.");
  page.unmount();
  open();
  expect(await screen.findByLabelText("Nom de la consultation")).toHaveValue("Eau chaude");
  expect(screen.getByLabelText(/Fournisseurs séparés/)).toHaveValue("Atelier B");
  await user.click(screen.getByLabelText("Inclure Coude DN 20"));
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-21");
  await user.click(screen.getByRole("button", { name: /Revoir la sélection/ }));
  await user.click(screen.getByRole("button", { name: /Valider les quantités/ }));
  expect(await screen.findByLabelText("Objet du mail")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: /Eau froide/ }));
  expect(screen.getByLabelText("Objet du mail")).toHaveValue("Robinetterie");
  await user.click(screen.getByRole("button", { name: "Réviser la demande" }));
  expect(screen.getByLabelText("Nom de la consultation")).toHaveValue("Eau froide");
  expect(screen.getByLabelText(/Fournisseurs séparés/)).toHaveValue("Atelier A");
});

it("garde l’historique accepté en lecture seule et le masque dès la bascule de compte", async () => {
  const user = userEvent.setup();
  const need = manualNeed({ key: "f", title: "Clapet", quantity: 5, unit: "u", lot: "Eau" });
  const batch = createBatch([toDraftLine(need, "5")!], ["Atelier A"], "2026-12-20", "EUR", [need]);
  batch.title = "Consultation privée";
  vi.mocked(readAcceptedConsultation).mockResolvedValue([batch]);
  const show = (id: string) => <ConsultationPage userId={id} tenantId="entreprise" estimating={false}
    versions={[{ id: "version", number: 1, accepted: true }]} />;
  const page = render(show("membre"));
  await user.click(screen.getByRole("button", { name: "Consultations fournisseurs" }));
  expect(await screen.findByRole("heading", { name: /Consultation privée · Lecture seule/ })).toBeVisible();
  expect(readAcceptedConsultation).toHaveBeenCalledWith("version", "entreprise/membre");
  expect(screen.queryByRole("button", { name: /Réviser|Intégrer|Envoyer/ })).toBeNull();
  page.rerender(show("autre"));
  expect(screen.queryByText(/Consultation privée/)).toBeNull();
  expect(readSupplyConsultation).not.toHaveBeenCalled();
});
