import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectSupplies, type Item } from "@/lib/estimates/consultation/needs";
import { readAcceptedConsultation, readMyConsultationTemplate, readSupplyConsultation } from "@/lib/estimates/consultation/read";
import { createBatch, manualNeed, toDraftLine } from "@/lib/estimates/consultation/drafts";
import { ConsultationPage } from "./ConsultationPage";
import { ArticleComparison } from "./ArticleComparison";
import { siteFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import SupplyConsultationDialog from "./SupplyConsultationDialog";
import { openWorkspace } from "./workspace";

vi.mock("@/lib/estimates/consultation/catalogue-actions", () => ({
  loadBook: async () => ({sellers:[], articles:[], links:[], admin:false}),
}));
vi.mock("@/lib/estimates/consultation/read", () => ({ readSupplyConsultation: vi.fn(), readAcceptedConsultation: vi.fn(), readMyConsultationTemplate: vi.fn() }));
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
  await user.click(screen.getByRole("button", { name: "Détails de l'offre de Fictif" }));
  const date = await screen.findByLabelText("Date de l'offre de Fictif");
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
  await user.click(await screen.findByText("Sources et conditions d'achat"));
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
  expect(screen.getByText(/Hors filtre - 1 sélection/)).toBeVisible();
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
  await user.click(screen.getByRole("button", { name: "Détails de l'offre de Fictif" }));
  await user.type(screen.getByLabelText("Date de l'offre de Fictif"), "2026-12-02");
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
  await user.click(screen.getByRole("button", { name: "Détails de l'offre de Fictif" }));
  await user.type(screen.getByLabelText("Date de l'offre de Fictif"), "2026-12-02");
  await user.type(screen.getByLabelText("Prix HT de Coude DN 20 chez Fictif"), "4,25");
  expect(screen.getByRole("button", { name: /Vérifier la reprise/ })).toBeDisabled();
});

it("borne la sélection groupée au filtre de prix, montre la sélection cachée et permet de la retirer", async () => {
  const user = userEvent.setup();
  render(<SupplyConsultationDialog versionId="version" items={[item]} numbers={{}} onPatchItem={vi.fn()} onClose={vi.fn()} />);
  const filter = await screen.findByLabelText("Prix d'achat");
  await user.selectOptions(filter, "current");
  await user.click(screen.getByRole("button", { name: "Décocher les résultats" }));
  expect(screen.getByText(/Hors filtre/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Revoir tous les besoins" }));
  expect(screen.getByLabelText("Inclure Coude DN 20")).toBeChecked();
  await user.selectOptions(filter, "current");
  await user.click(screen.getByRole("checkbox", { name: /Coude DN 20/ }));
  expect(screen.queryByText(/Hors filtre/)).toBeNull();
});

it("coche selon le prix d’achat, garde la quantité saisie et limite le menu aux résultats visibles", async () => {
  const user = userEvent.setup();
  const data = snapshot(item);
  const other = { ...item, id: "vanne", title: "Vanne DN 15", unit_price_ht_cents: 0 };
  const priced = { ...item, id: "tube", title: "Tube cuivre", selected_supplier_price_id: "offre", product_id: "produit" };
  const current = collectSupplies([priced], [], { ...data, staleDays: 90, references: new Map(),
    tariffs: new Map([["offre", { date: "2026-12-01", unit: "u", unit_price_cents: 510, currency: "EUR",
      valid_from: "2026-12-01", valid_to: "2027-05-01", supplier: "Vendeur", product: "produit", is_active: true }]]) });
  data.groups.push(...snapshot(other).groups, ...current);
  vi.mocked(readSupplyConsultation).mockResolvedValue(data);
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  const menu = await screen.findByRole("combobox", { name: "Fournitures à consulter" });
  expect(menu).toHaveValue("review");
  expect(screen.getByText("2 articles sélectionnés")).toBeVisible();
  const quantity = screen.getByLabelText("Quantité à consulter pour Vanne DN 15");
  await user.clear(quantity);
  await user.type(quantity, "12");
  await user.selectOptions(menu, "missing");
  expect(screen.getByLabelText("Inclure Vanne DN 15")).toBeChecked();
  expect(screen.getByLabelText("Inclure Coude DN 20")).not.toBeChecked();
  expect(screen.getByLabelText("Inclure Tube cuivre")).not.toBeChecked();
  await user.selectOptions(menu, "all");
  expect(screen.getByText("3 articles sélectionnés")).toBeVisible();
  expect(quantity).toHaveValue("12");
  await user.type(screen.getByLabelText("Rechercher un article"), "DN");
  await user.selectOptions(screen.getByRole("combobox", { name: "Sélection dans les résultats" }), "missing");
  expect(screen.getByText(/Hors filtre - 1 sélection/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Revoir tous les besoins" }));
  expect(screen.getByLabelText("Inclure Tube cuivre")).toBeChecked();
  expect(screen.getByLabelText("Inclure Coude DN 20")).not.toBeChecked();
  expect(menu).toHaveValue("");
  await user.selectOptions(menu, "review");
  expect(screen.getByLabelText("Inclure Tube cuivre")).not.toBeChecked();
  expect(screen.getByLabelText("Inclure Coude DN 20")).toBeChecked();
  expect(screen.getByLabelText("Quantité à consulter pour Vanne DN 15")).toHaveValue("12");
});

it("laisse parcourir les cinq étapes sans envoi et garde la saisie en cours", async () => {
  const user = userEvent.setup();
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  const steps = within(await screen.findByRole("navigation", { name: "Étapes de la consultation" }));
  expect(steps.getAllByRole("button")).toHaveLength(5);
  await user.click(screen.getByRole("button", { name: "Ajouter hors catalogue" }));
  await user.type(screen.getByLabelText("Désignation"), "Vanne");
  for (const label of ["Demandes envoyées", "Réponses et comparaison", "Kits et prix"]) {
    const step = steps.getByRole("button", { name: label });
    await user.click(step);
    expect(step).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("button", { name: "Voir la préparation" })).toBeVisible();
  }
  await user.click(steps.getByRole("button", { name: /Besoins/ }));
  expect(screen.getByLabelText("Désignation")).toHaveValue("Vanne");
});

it("réserve la barre du bas de l’application aux deux étapes de la page, sans décaler le dialogue", async () => {
  const user = userEvent.setup();
  const props = { versionId: "version", items: [item], numbers: {}, onClose: vi.fn() };
  const page = render(<SupplyConsultationDialog {...props} inline />);
  const next = await screen.findByRole("button", { name: "Choisir les fournisseurs" });
  expect(next.closest("[data-page-bottom-band]")).toHaveClass("md:bottom-(--shell-bottom-offset)");
  await user.click(screen.getByRole("button", { name: /Préparation/ }));
  const prepare = screen.getByRole("button", { name: "Préparer le brouillon" });
  expect(prepare.closest("[data-page-bottom-band]")).toHaveClass("md:bottom-(--shell-bottom-offset)");
  page.unmount();

  render(<SupplyConsultationDialog {...props} />);
  const review = await screen.findByRole("button", { name: /Revoir la sélection/ });
  expect(review.closest("[data-page-bottom-band]")).toBeNull();
  expect(review.parentElement).toHaveClass("bottom-0");
});

it("bloque la validation d’une ligne sans quantité même après une sélection groupée", async () => {
  const user = userEvent.setup();
  vi.mocked(readSupplyConsultation).mockResolvedValue(snapshot({ ...item, quantity: null }));
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  await user.selectOptions(await screen.findByRole("combobox", { name: "Fournitures à consulter" }), "all");
  const field = screen.getByLabelText("Quantité à consulter pour Coude DN 20");
  expect(field).toHaveValue("");
  const next = screen.getByRole("button", { name: "Choisir les fournisseurs" });
  expect(next).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /Préparation/ }));
  expect(screen.getByRole("button", { name: "Préparer le brouillon" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /Besoins/ }));
  const quantity = screen.getByLabelText("Quantité à consulter pour Coude DN 20");
  await user.type(quantity, "5");
  await user.click(screen.getByRole("button", { name: "Choisir les fournisseurs" }));
  expect(screen.getByText(/Coude DN 20 - 5 u/)).toBeVisible();
});

it("propose une première saisie vide, retient l’article ajouté puis prépare un brouillon sans envoi", async () => {
  const user = userEvent.setup();
  vi.mocked(readSupplyConsultation).mockResolvedValue({ ...snapshot(item), groups: [], note: "Aucun poste de métré." });
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  expect(await screen.findByText("Ajoutez votre premier article")).toBeVisible();
  expect(screen.queryByLabelText("Prix d'achat")).toBeNull();
  expect(screen.queryByLabelText(/Fournisseurs séparés/)).toBeNull();
  expect(screen.getByRole("button", { name: "Préparation" })).toBeEnabled();
  expect(screen.queryByRole("checkbox", { name: /Garder brouillons et offres/ })).toBeNull();
  await user.type(screen.getByLabelText("Désignation"), "Réducteur DN 20");
  await user.type(screen.getByLabelText("Unité"), "u");
  const add = screen.getByRole("button", { name: "Ajouter l'article" });
  expect(add).toBeDisabled();
  await user.type(screen.getByLabelText("Quantité"), "2");
  await user.click(add);
  expect(screen.getByLabelText("Inclure Réducteur DN 20")).toBeChecked();
  expect(screen.getByText("1 article sélectionné")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Choisir les fournisseurs" }));
  expect(screen.getByText(/Réducteur DN 20 - 2 u/)).toBeVisible();
  const prepare = screen.getByRole("button", { name: "Préparer le brouillon" });
  expect(prepare).toBeDisabled();
  await user.type(screen.getByLabelText(/Fournisseurs séparés/), "Vendeur fictif");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-21");
  await user.click(prepare);
  expect(await screen.findByLabelText("Objet du mail")).toBeVisible();
  expect(screen.getByRole("button", { name: "Brouillons" })).toHaveAttribute("aria-current", "step");
});

it("ouvre le mail depuis les besoins et copie le modèle complet sans changer le brouillon personnalisé", async () => {
  const user = userEvent.setup();
  vi.mocked(readMyConsultationTemplate).mockResolvedValueOnce({
    message: "Bonjour {fournisseur},\n{lignes}\n{livraison}\nMerci !",
    line: "- {quantité} {désignation}[ - {référence}]",
  });
  render(<SupplyConsultationDialog inline versionId="version" items={[item]} numbers={{}} onClose={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: "Choisir les fournisseurs" }));
  await user.type(screen.getByLabelText(/Fournisseurs séparés/), "Atelier A");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-21");
  await user.click(screen.getByRole("button", { name: "Préparer le brouillon" }));
  await user.type(await screen.findByLabelText("Introduction personnalisée"), "Texte enregistré");
  await user.type(screen.getByLabelText("Signature"), "Bureau étude");
  await user.type(screen.getByLabelText("Adresse du fournisseur"), "devis@example.test");
  await user.click(screen.getByRole("button", { name: /^Besoins/ }));
  await user.click(screen.getByRole("button", { name: "Voir le mail" }));
  const preview = () => screen.getByTestId("supply-consultation-preview");
  const saved = preview().textContent;
  expect(saved).toContain("Texte enregistré");
  expect(saved).not.toContain("[A001]");
  const write = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(screen.getByRole("button", { name: "Copier l’adresse" }));
  expect(write).toHaveBeenLastCalledWith("devis@example.test");
  await user.click(screen.getByRole("button", { name: "Copier l'objet" }));
  expect(write).toHaveBeenLastCalledWith(expect.stringContaining("Demande de prix"));
  await user.click(screen.getByRole("button", { name: "Utiliser mon modèle" }));
  await screen.findByRole("button", { name: "Revoir le brouillon" });
  expect(preview().textContent).toBe("Bonjour Atelier A,\n- 3 u Coude DN20\nMerci !\n\nBureau étude");
  const copy = screen.getByRole("button", { name: "Copier le mail" });
  expect(copy.compareDocumentPosition(preview()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(copy);
  await waitFor(() => expect(write).toHaveBeenLastCalledWith(preview().textContent));
  write.mockRestore();
  await user.click(screen.getByRole("button", { name: "Revoir le brouillon" }));
  expect(preview().textContent).toBe(saved);
  expect(screen.getByLabelText("Signature")).toHaveValue("Bureau étude");
  expect(screen.getByRole("checkbox", { name: /envoyé cette demande/ })).not.toBeChecked();
});

it("conserve la ligne en cours en revenant des fournisseurs, sans l’ajouter d’office", async () => {
  const user = userEvent.setup();
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: "Ajouter hors catalogue" }));
  await user.type(screen.getByLabelText("Désignation"), "Raccord");
  await user.click(screen.getByRole("button", { name: "Choisir les fournisseurs" }));
  await user.type(screen.getByLabelText(/Fournisseurs séparés/), "Atelier A ; Atelier B");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-21");
  expect(screen.getByRole("button", { name: "Préparer les brouillons" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Terminer la saisie" }));
  expect(screen.getByLabelText("Désignation")).toHaveValue("Raccord");
  expect(screen.getByText("1 article sélectionné")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Préparation/ }));
  await user.click(screen.getByRole("button", { name: "Abandonner la saisie" }));
  expect(screen.getByRole("button", { name: "Préparer les brouillons" })).toBeEnabled();
});

it("recherche sans accents ni espaces et limite la sélection groupée aux articles visibles", async () => {
  const user = userEvent.setup();
  const data = snapshot(item);
  data.groups[0].lines[0].kit = { id: "kit", title: "Panoplie", quantity: 1 };
  for (const id of ["25", "32"]) data.groups.push(...snapshot({ ...item, id, title: "Réducteur DN " + id }).groups);
  vi.mocked(readSupplyConsultation).mockResolvedValue(data);
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  const search = await screen.findByLabelText("Rechercher un article");
  expect(screen.getByLabelText("Consulter Panoplie")).toBeVisible();
  await user.type(search, "reducteur DN");
  expect(screen.queryByLabelText("Consulter Panoplie")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Décocher les résultats" }));
  expect(screen.getByText(/Hors filtre/)).toBeVisible();
  expect(screen.getByText("1 article sélectionné")).toBeVisible();
  await user.type(search, "25");
  expect(screen.getByRole("article", { name: "Réducteur DN 25" })).toBeVisible();
  expect(screen.queryByRole("article", { name: "Réducteur DN 32" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Revoir tous les besoins" }));
  expect(screen.getByLabelText("Inclure Coude DN 20")).toBeChecked();
  expect(screen.getByLabelText("Inclure Réducteur DN 32")).not.toBeChecked();
});

it("sépare les familles et restaure la préparation inachevée à la réouverture de l’affaire", async () => {
  const user = userEvent.setup();
  const open = () => render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  const page = open();
  const next = async () => user.click(await screen.findByRole("button", { name: "Choisir les fournisseurs" }));
  await next();
  await user.type(await screen.findByLabelText("Nom de la consultation"), "Eau froide");
  await user.type(screen.getByLabelText(/Fournisseurs séparés/), "Atelier A");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-20");
  await user.click(screen.getByRole("button", { name: "Préparer le brouillon" }));
  await user.type(await screen.findByLabelText("Objet du mail"), "Robinetterie");
  await user.click(screen.getByRole("button", { name: "Nouvelle consultation" }));
  expect(screen.getByLabelText("Inclure Coude DN 20")).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Choisir les fournisseurs" })).toBeDisabled();
  await user.click(screen.getByLabelText("Inclure Coude DN 20"));
  await next();
  await user.type(screen.getByLabelText("Nom de la consultation"), "Eau chaude");
  await user.type(screen.getByLabelText(/Fournisseurs séparés/), "Atelier B");
  await user.click(screen.getByRole("button", { name: "Relire les sources" }));
  await screen.findByText("Sources à jour.");
  page.unmount();
  open();
  await next();
  expect(await screen.findByLabelText("Nom de la consultation")).toHaveValue("Eau chaude");
  expect(screen.getByLabelText(/Fournisseurs séparés/)).toHaveValue("Atelier B");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-21");
  await user.click(screen.getByRole("button", { name: "Préparer le brouillon" }));
  expect(await screen.findByLabelText("Objet du mail")).toHaveValue("");
  const picker = screen.getByRole("button", { name: /Choisir une consultation.*Eau chaude/ });
  expect(within(picker).getByText("Choisir une consultation")).not.toHaveClass("sr-only");
  expect(picker).toHaveAccessibleName(/2 consultations disponibles/);
  await user.click(picker);
  await user.click(screen.getByRole("button", { name: /Eau froide/ }));
  expect(picker).toHaveAccessibleName(/Choisir une consultation.*Eau froide/);
  expect(screen.getByLabelText("Objet du mail")).toHaveValue("Robinetterie");
  await user.click(screen.getByRole("button", { name: "Réviser la demande" }));
  await next();
  expect(screen.getByLabelText("Nom de la consultation")).toHaveValue("Eau froide");
  expect(screen.getByLabelText(/Fournisseurs séparés/)).toHaveValue("Atelier A");
});

it("aligne chaque prix sur son article et son fournisseur, y compris un prix seul et une ligne non demandée", async () => {
  const user = userEvent.setup();
  const needs = ["Sonde", "Vanne"].map(title => manualNeed({ key: title, title, quantity: 4, unit: "u", lot: "" }));
  const suppliers = ["Atelier A", "Atelier B", "Atelier C"];
  const batch = createBatch(needs.map(need => toDraftLine(need, "4")!), suppliers, "2026-12-20", "EUR", needs);
  batch.recipients[0].articles[0].excluded = true;
  batch.recipients[1].articles[0].proof = "Inclus dans le poste A002";
  Object.assign(batch.recipients[2].articles[0], { unitOnly: true, price: "12,10", delay: "3 jours", proof: "Offre p. 2" });
  const article = vi.fn(), onOffer = vi.fn();
  render(<ArticleComparison batch={batch} currency="EUR" editable today="2026-12-14" article={article}
    ready={async () => true} canApply={() => false} onOffer={onOffer} />);
  const table = within(screen.getByRole("table", { name: "Comparaison par article" }));
  expect(table.getAllByRole("columnheader").map(h => h.textContent)).toEqual(["Article", "Quantité", ...suppliers]);
  const rows = table.getAllByRole("row");
  expect(rows).toHaveLength(3);
  const [quantity, first, second, third] = within(rows[1]).getAllByRole("cell");
  expect(quantity).toHaveTextContent("4 u");
  expect(first).toHaveTextContent("Non demandé");
  expect(second).toHaveTextContent("Inclus dans le poste A002");
  expect(within(second).getByRole("textbox")).toHaveValue("");
  expect(third).toHaveTextContent("PU seul");
  expect(within(third).getByRole("textbox")).toHaveValue("12,10");
  await user.click(table.getByRole("button", { name: /A001.*Sonde/ }));
  expect(within(third).getByLabelText("Délai de Sonde chez Atelier C")).toHaveValue("3 jours");
  expect(third).toHaveTextContent("Offre p. 2");
  await user.type(table.getByLabelText("Prix HT de Vanne chez Atelier B"), "5");
  expect(article).toHaveBeenCalledWith(1, 1, { price: "5" });
  expect(onOffer).not.toHaveBeenCalled();
});

it("regroupe les trois sources dans un menu et conserve le texte en changeant de source", async () => {
  const user = userEvent.setup();
  render(<SupplyConsultationDialog versionId="version" items={[item]} numbers={{}} onPatchItem={vi.fn()} onClose={vi.fn()} />);
  await user.type(await screen.findByLabelText(/Fournisseurs séparés/), "Fictif");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-20");
  await user.click(screen.getByRole("button", { name: /Revoir la sélection/ }));
  await user.click(screen.getByRole("button", { name: /Valider les quantités/ }));
  await screen.findByTestId("supply-consultation-preview");
  await user.click(screen.getByRole("button", { name: "Réponses et comparaison" }));
  expect(screen.getByLabelText("Date de l'offre de Fictif")).not.toBeVisible();
  const choose = async (name: string) => {
    await user.click(screen.getByRole("button", { name: "Importer une réponse de Fictif" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  };
  await choose("Coller du texte");
  const text = screen.getByLabelText("Texte du devis ou du mail");
  await user.type(text, "Demande en cours");
  await choose("Tableau Excel");
  expect(screen.getByLabelText(/Tableau Excel retourné/)).toBeVisible();
  expect(text).not.toBeVisible();
  await choose("Devis PDF");
  expect(screen.getByLabelText(/Devis PDF avec texte/)).toBeVisible();
  await choose("Coller du texte");
  expect(text).toHaveValue("Demande en cours");
});

it("retrouve la note interne du bon fournisseur sans créer de réponse ni changer le brouillon", async () => {
  const user = userEvent.setup();
  const patch = vi.fn();
  const open = () => render(<SupplyConsultationDialog versionId="version" items={[item]} numbers={{}} onPatchItem={patch} onClose={vi.fn()} />);
  const view = open();
  await user.type(await screen.findByLabelText(/Fournisseurs séparés/), "Atelier A ; Atelier B");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-20");
  await user.click(screen.getByRole("button", { name: /Revoir la sélection/ }));
  await user.click(screen.getByRole("button", { name: /Valider les quantités/ }));
  const preview = (await screen.findByTestId("supply-consultation-preview")).textContent;
  const offers = async () => user.click(await screen.findByRole("button", { name: "Réponses et comparaison" }));
  await offers();
  await user.click(screen.getByRole("button", { name: "Ajouter la date à la note de Atelier A" }));
  await user.type(screen.getByLabelText("Note interne de Atelier A"), "Transféré à contact@example.test{Enter}Relancer demain");
  await screen.findByText("Consultation enregistrée sur votre compte.");
  view.unmount();
  window.sessionStorage.clear();
  open();
  await offers();
  expect(screen.getByLabelText("Note interne de Atelier A")).toHaveValue("14/12/2026 Transféré à contact@example.test\nRelancer demain");
  expect(screen.getByLabelText("Note interne de Atelier B")).toHaveValue("");
  expect(screen.getByLabelText("Conditions de Atelier A")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Brouillons" }));
  expect(screen.getByLabelText("Objet du mail")).toBeEnabled();
  expect(screen.getByTestId("supply-consultation-preview").textContent).toBe(preview);
  expect(patch).not.toHaveBeenCalled();
});

it("ouvre le suivi et garde les sources d’un envoi sans échéance accessibles sans réécriture", async () => {
  const user = userEvent.setup();
  const entry = { key: "article", title: "Sonde", quantity: 2, unit: "u", lot: "Mesure" };
  const need = manualNeed(entry);
  const batch = createBatch([toDraftLine(need, "2")!], ["Atelier A"], "", "EUR", [need]);
  batch.recipients[0].requested = true;
  const id = "1234567890abcdef";
  const link = "https://mail.google.com/mail/u/?authuser=achats%40example.test#all/" + id;
  batch.lines[0].sources = ["Atelier A · Gmail " + id + " " + link, "Gmail " + id + " https://example.test/" + id];
  const work = { batches: [batch], manual: [entry], choices: {}, whole: [] };
  const read = vi.fn(async () => Response.json({ data: { scope: "entreprise/membre/version", revision: crypto.randomUUID(), work } }));
  vi.stubGlobal("fetch", read);
  vi.mocked(readSupplyConsultation).mockResolvedValue({ ...snapshot(item), groups: [] });
  const original = window.location.href;
  try {
    window.history.replaceState(null, "", "?consultations=1&suivi=1");
    render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Réponses et comparaison" })).toHaveAttribute("aria-current", "step");
    expect(screen.queryByRole("button", { name: /Options d'enregistrement|Copie locale activée/ })).toBeNull();
    expect(screen.queryByText(/Garder brouillons et offres/)).toBeNull();
    expect(screen.getByText("Consultation enregistrée sur votre compte.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Demandes envoyées" }));
    expect(screen.getByText("Aucune échéance précisée dans la demande.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Sources internes" }));
    expect(screen.getByRole("link", { name: /Ouvrir dans Gmail/ })).toHaveAttribute("href", link);
    // Visiting the first two steps must not create a revision of the saved request.
    await user.click(screen.getByRole("button", { name: /Besoins/ }));
    expect(screen.getByText("Besoins de la consultation")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Choisir les fournisseurs" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Préparation/ }));
    expect(screen.getByText("Préparation de la demande")).toBeVisible();
    expect(screen.getByRole("button", { name: "Réviser la demande" })).toBeEnabled();
    expect(screen.queryByLabelText("Nom de la consultation")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Réponses et comparaison" }));
    expect(screen.getByRole("table", { name: "Comparaison par article" })).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    window.history.replaceState(null, "", original);
  }
});

it("identifie l’ancienne demande et ses besoins retirés avant toute révision de la dernière version", async () => {
  const user = userEvent.setup();
  const need = manualNeed({ key: "f", title: "Clapet", quantity: 5, unit: "u", lot: "Eau" });
  const first = createBatch([toDraftLine(need, "5")!], ["Atelier A"], "2026-12-20", "EUR", [need]);
  const last = createBatch([toDraftLine(need, "7")!], ["Atelier B"], "2026-12-21", "EUR", [need], first);
  first.created = "2026-12-01T10:00:00Z";
  const work = { batches: [first, last], manual: [], choices: {}, whole: [] };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { scope: "entreprise/membre/version", revision: crypto.randomUUID(), work } })));
  vi.mocked(readSupplyConsultation).mockResolvedValue({ ...snapshot(item), groups: [] });
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  const picker = await screen.findByRole("button", { name: /Choisir une consultation/ });
  expect(picker).toHaveAccessibleName(/1 consultation disponible/);
  await user.click(picker);
  await user.selectOptions(screen.getByLabelText("Historique des consultations"), "0");
  await user.click(screen.getByRole("button", { name: /Besoins 1/ }));
  expect(screen.getByText("5 u")).toBeVisible();
  expect(screen.getByText(/Ancienne version du/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /Réviser/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Voir la dernière version" }));
  expect(screen.getByText("7 u")).toBeVisible();
  expect(screen.getByRole("button", { name: "Réviser la demande" })).toBeVisible();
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
  expect(await screen.findByRole("heading", { name: /Consultation privée - Lecture seule/ })).toBeVisible();
  expect(readAcceptedConsultation).toHaveBeenCalledWith("version", "entreprise/membre");
  expect(screen.queryByRole("button", { name: /Réviser|Intégrer|Envoyer/ })).toBeNull();
  page.rerender(show("autre"));
  expect(screen.queryByText(/Consultation privée/)).toBeNull();
  expect(readSupplyConsultation).not.toHaveBeenCalled();
});

it("ouvre la fiche du besoin regroupé sans changer la sélection ni la quantité", async () => {
  const user = userEvent.setup();
  const catalogue = { id: crypto.randomUUID(), reference: "TUB-VERT-7" };
  const entry = { key: "a", title: "Tube vert", lot: "", unit: "m", quantity: 12, catalogue };
  const work = { manual: [entry], choices: {}, whole: [], batches: [] };
  const read = vi.fn(async () => Response.json({ data: { scope: "entreprise/membre/version", revision: crypto.randomUUID(), work } }));
  vi.stubGlobal("fetch", read);
  vi.mocked(readSupplyConsultation).mockResolvedValue({ ...snapshot(item), groups: [] });
  render(<SupplyConsultationDialog inline versionId="version" items={[]} numbers={{}} onClose={vi.fn()} />);
  expect(await screen.findByRole("link", { name: /TUB-VERT-7/ })).toHaveAttribute("target", "_blank");
  await user.click(screen.getByRole("button", { name: /Préparation 1/ }));
  const link = screen.getByRole("link", { name: /TUB-VERT-7/ });
  expect(link).toHaveAttribute("href", "/dashboard/products?product_id=" + catalogue.id);
  expect(link.closest("label")).toBeNull();
  expect(screen.getByRole("checkbox", { name: /Tube vert - 12 m/ })).toBeChecked();
  expect(read).toHaveBeenCalledTimes(1);
});
