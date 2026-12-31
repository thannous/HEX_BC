import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import { AddManualPosteButton, AddManualPosteDialog } from "@/components/takeoff/AddManualPosteDialog";

const PROJECT_ID = "7c1e0000-0000-4000-8000-000000000020";
const ITEM_1 = "11111111-1111-4111-8111-111111111111";
const ITEM_2 = "22222222-2222-4222-8222-222222222222";
const CREATED_ID = "33333333-3333-4333-8333-333333333333";

function snapshot(overrides: {
  canWrite?: boolean;
  revision?: number;
  currentNull?: boolean;
  items?: Array<{ id: string; label: string; expectedUnit?: string; sections?: Array<{ id: string; title: string }>; origin?: { kind?: string; intentId?: string | null } }>;
} = {}) {
  // The GET route's real answer: the API envelope around the snapshot.
  return { ok: true, data: {
    canWrite: overrides.canWrite ?? true,
    current: overrides.currentNull ? null : {
      revision: overrides.revision ?? 3,
      items: overrides.items ?? [
        { id: ITEM_1, label: "Tube cuivre DN 20", sections: [{ id: "s1", title: "Plomberie" }, { id: "s2", title: "Alimentation" }], origin: { kind: "dpgf" } },
        { id: ITEM_2, label: "Robinet d’arrêt", sections: [{ id: "s1", title: "Plomberie" }, { id: "s2", title: "Alimentation" }], origin: { kind: "dpgf" } },
      ],
    },
  } };
}

function mount(props: Partial<React.ComponentProps<typeof AddManualPosteButton>> = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AddManualPosteButton projectId={PROJECT_ID} {...props} />
    </SWRConfig>,
  );
}

describe("AddManualPosteButton & AddManualPosteDialog", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("never reuses the exact « Ajouter un poste » label and honors WCAG Label-in-Name when compact", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(snapshot())));
    mount({ compact: true });

    const trigger = screen.getByRole("button", { name: "Nouveau poste : ajouter un poste manuel" });
    expect(trigger).toHaveAttribute("title", "Nouveau poste : ajouter un poste manuel");
    expect(trigger).toHaveTextContent("Nouveau poste");
    expect(screen.getByText("Nouveau poste")).toHaveClass("max-2xl:sr-only");
    expect(screen.queryByRole("button", { name: "Ajouter un poste" })).toBeNull();

    fireEvent.click(trigger);
    await screen.findByLabelText("Désignation du poste");
    expect(screen.queryByRole("form", { name: "Ajouter un poste" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ajouter un poste" })).toBeNull();
  });

  it("loads sections, validates designation, fills quick units, submits payload, and reports created poste", async () => {
    const onAdded = vi.fn();
    let capturedIntent = "";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        if (capturedIntent) {
          return Response.json(snapshot({
            revision: 4,
            items: [
              { id: ITEM_1, label: "Tube cuivre DN 20", sections: [{ id: "s1", title: "Plomberie" }, { id: "s2", title: "Alimentation" }] },
              { id: CREATED_ID, label: "Collecteur principal", origin: { kind: "manual", intentId: capturedIntent } },
            ],
          }));
        }
        return Response.json(snapshot());
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { intent_key: string };
      capturedIntent = parsed.intent_key;
      return Response.json({ revisionId: "rev-4", revision: 4, contentSha256: "a".repeat(64), replayed: false });
    });
    vi.stubGlobal("fetch", fetchMock);

    mount({ onAdded });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));

    const labelInput = await screen.findByLabelText("Désignation du poste");
    // The form is mounted before the effect transfers focus from the dialog.
    await waitFor(() => expect(labelInput).toHaveFocus());

    const sectionSelect = screen.getByLabelText("Section");
    expect(within(sectionSelect).getAllByRole("option")).toHaveLength(2);
    expect(within(sectionSelect).getByRole("option", { name: "Postes ajoutés" })).toHaveValue("");
    expect(within(sectionSelect).getByRole("option", { name: "Plomberie / Alimentation" })).toHaveValue(ITEM_1);

    fireEvent.click(screen.getByRole("button", { name: "m²" }));
    expect(screen.getByLabelText("Unité (vide : à préciser)")).toHaveValue("m²");

    fireEvent.change(labelInput, { target: { value: "   " } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(screen.getByRole("alert")).toHaveTextContent("La désignation du poste est obligatoire.");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.change(labelInput, { target: { value: "  Collecteur principal  " } });
    fireEvent.change(sectionSelect, { target: { value: ITEM_1 } });
    fireEvent.change(screen.getByLabelText("Base de mesure"), { target: { value: "Surface nette" } });
    fireEvent.click(screen.getByRole("button", { name: "Précisions techniques (optionnel)" }));
    fireEvent.change(screen.getByLabelText("Réseau"), { target: { value: "EF" } });
    fireEvent.change(screen.getByLabelText("Matière"), { target: { value: "Cuivre" } });
    fireEvent.change(screen.getByLabelText("Diamètre"), { target: { value: "DN 32" } });

    fireEvent.click(screen.getByRole("button", { name: "Ajouter au métré" }));

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded).toHaveBeenCalledWith({
      itemId: CREATED_ID,
      label: "Collecteur principal",
      revision: 4,
      opened: false,
      openFailed: false,
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(postCall?.[0]).toBe(`/api/affaires/${PROJECT_ID}/takeoff/item-list/items`);
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      expected_revision: 3,
      label: "Collecteur principal",
      expected_unit: "m²",
      measurement_basis: "Surface nette",
      qualifiers: { network: "EF", material: "Cuivre", diameter: "DN 32" },
      section_of_item_id: ITEM_1,
    });
  });

  it("keeps the same intent_key across unanswered and 5xx failures, reloads on 409, and clears removed sections", async () => {
    const sentIntents: string[] = [];
    const sentRevisions: number[] = [];
    const sentSections: Array<string | null> = [];
    let getCount = 0;
    let postAttempt = 0;

    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") {
        getCount += 1;
        return Response.json(getCount === 1
          ? snapshot({ revision: 3 })
          : snapshot({ revision: 5, items: [{ id: ITEM_2, label: "Robinet d’arrêt", origin: { kind: "dpgf" } }] }));
      }
      postAttempt += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        intent_key: string;
        expected_revision: number;
        section_of_item_id: string | null;
      };
      sentIntents.push(body.intent_key);
      sentRevisions.push(body.expected_revision);
      sentSections.push(body.section_of_item_id);
      if (postAttempt === 1) {
        throw new Error("Network down");
      }
      if (postAttempt === 2) {
        return Response.json({ error: { message: "Erreur serveur temporaire." } }, { status: 500 });
      }
      if (postAttempt === 3) {
        return Response.json({ error: { message: "La liste a changé ailleurs." } }, { status: 409 });
      }
      return Response.json({ revisionId: "rev-6", revision: 6, contentSha256: "b".repeat(64), replayed: false });
    }));

    const onAdded = vi.fn();
    mount({ onAdded });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    const input = await screen.findByLabelText("Désignation du poste");
    fireEvent.change(input, { target: { value: "Vanne d’équilibrage" } });
    fireEvent.change(screen.getByLabelText("Section"), { target: { value: ITEM_1 } });

    fireEvent.click(screen.getByRole("button", { name: "Ajouter au métré" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de joindre le serveur");

    fireEvent.click(screen.getByRole("button", { name: "Ajouter au métré" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Erreur serveur temporaire.");
    expect(sentIntents[1]).toBe(sentIntents[0]);

    fireEvent.click(screen.getByRole("button", { name: "Ajouter au métré" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("La liste a changé ailleurs.");
    expect(sentIntents[2]).toBe(sentIntents[0]);
    expect(sentRevisions).toEqual([3, 3, 3]);
    expect(sentSections).toEqual([ITEM_1, ITEM_1, ITEM_1]);

    // After 409 reload removes the section ITEM_1, resubmission clears stale section_of_item_id and rotates intent_key.
    await waitFor(() => expect(screen.queryByLabelText("Section")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Ajouter au métré" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(sentRevisions[3]).toBe(5);
    expect(sentSections[3]).toBeNull();
    expect(sentIntents[3]).not.toBe(sentIntents[2]);
  });

  it("requires write access and accepts the first manual item without a prior list", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(snapshot({ canWrite: false }))));
    const { unmount } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    expect(await screen.findByText("Lecture seule : seul un opérateur du métré peut ajouter un poste.")).toBeVisible();
    expect(screen.queryByLabelText("Désignation du poste")).toBeNull();
    unmount();

    const firstPost = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(snapshot({ currentNull: true }));
      firstPost(JSON.parse(String(init.body)));
      return Response.json({ error: { message: "Vérification du premier poste" } }, { status: 422 });
    }));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    expect(await screen.findByLabelText("Désignation du poste")).toBeVisible();
    expect(screen.getByText(/Premier poste de la liste/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "Robinet de puisage" } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Vérification du premier poste");
    expect(firstPost).toHaveBeenCalledWith(expect.objectContaining({ expected_revision: 0, without_template: true }));

  });

  it("supports « Ajouter et ouvrir le poste » and surfaces openFailed when createdId cannot be resolved", async () => {
    const onOpenPoste = vi.fn();
    const onAdded = vi.fn();
    let capturedIntent = "";
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json(snapshot({
          revision: capturedIntent ? 4 : 3,
          items: capturedIntent
            ? [
              { id: ITEM_1, label: "Existant" },
              { id: CREATED_ID, label: "Poste ouvert immédiatement", origin: { kind: "manual", intentId: capturedIntent } },
            ]
            : [{ id: ITEM_1, label: "Existant" }],
        }));
      }
      capturedIntent = (JSON.parse(String(init?.body ?? "{}")) as { intent_key: string }).intent_key;
      return Response.json({ revisionId: "rev-4", revision: 4, contentSha256: "c".repeat(64), replayed: false });
    }));

    const { unmount } = mount({ onOpenPoste, onAdded });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    fireEvent.change(await screen.findByLabelText("Désignation du poste"), { target: { value: "Poste ouvert immédiatement" } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter et ouvrir le poste" }));

    await waitFor(() => expect(onOpenPoste).toHaveBeenCalledWith(CREATED_ID));
    expect(onAdded).toHaveBeenCalledWith({
      itemId: CREATED_ID,
      label: "Poste ouvert immédiatement",
      revision: 4,
      opened: true,
      openFailed: false,
    });
    unmount();

    onOpenPoste.mockReset();
    onAdded.mockReset();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json(snapshot({ revision: 3, items: [{ id: ITEM_1, label: "Existant" }] }));
      }
      return Response.json({ revisionId: "rev-4", revision: 4, contentSha256: "d".repeat(64), replayed: false });
    }));
    mount({ onOpenPoste, onAdded });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    fireEvent.change(await screen.findByLabelText("Désignation du poste"), { target: { value: "Introuvable après reload" } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter et ouvrir le poste" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({
      itemId: null,
      label: "Introuvable après reload",
      revision: 3,
      opened: false,
      openFailed: true,
    }));
    expect(onOpenPoste).not.toHaveBeenCalled();
  });
});

// The poste detail's one dialog, opened on a plan (« Nouveau poste », 2026-12-09): where the server says the plan's
// analysis takes the poste, its primary action is « Créer et mesurer »; elsewhere it adds to the list and says why.
describe("AddManualPosteDialog on a plan", () => {
  const JOB = "44444444-4444-4444-8444-444444444444";
  const ANSWER = "55555555-5555-4555-8555-555555555555";
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function stub(allowed: boolean, posted: Array<{ url: string; body: Record<string, unknown> }>) {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "GET") {
        if (url.includes("/takeoff/manual-postes?analyse=")) {
          expect(url).toContain(`analyse=${JOB}`);
          return Response.json({ ok: true, data: { allowed } });
        }
        return Response.json(snapshot());
      }
      posted.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return url.endsWith("/takeoff/manual-postes")
        ? Response.json({ ok: true, data: { item_id: CREATED_ID, answer_id: ANSWER, list_revision: 4, replayed: false } })
        : Response.json({ ok: true, data: { revisionId: "rev-4", revision: 4, contentSha256: "a".repeat(64), replayed: false } });
    }));
  }

  function openOnPlan(onCreated = vi.fn()) {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <AddManualPosteDialog projectId={PROJECT_ID} open onOpenChange={vi.fn()} plan={{ jobId: JOB, onCreated }} />
      </SWRConfig>,
    );
    return onCreated;
  }

  it("creates the poste in the plan's analysis and hands it to the detail to point, with the same fields and sections", async () => {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    stub(true, posted);
    const onCreated = openOnPlan();
    const create = await screen.findByRole("button", { name: "Créer et mesurer" });
    expect(screen.getByLabelText<HTMLInputElement>("Unité (vide : à préciser)").value).toBe("u");
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "Siphon de sol" } });
    fireEvent.change(screen.getByLabelText("Section"), { target: { value: ITEM_1 } });
    fireEvent.click(create);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ itemId: CREATED_ID, answerId: ANSWER, label: "Siphon de sol" }));
    expect(posted).toEqual([{ url: `/api/affaires/${PROJECT_ID}/takeoff/manual-postes`, body: expect.objectContaining({
      job_id: JOB, label: "Siphon de sol", unit: "u", section_of_item_id: ITEM_1, measurement_basis: null, qualifiers: {} }) }]);
  });

  it("proposes the unit the name says, says so, and stops once the member touches the unit", async () => {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    stub(false, posted);
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    const label = await screen.findByLabelText("Désignation du poste");
    const unit = screen.getByLabelText<HTMLInputElement>("Unité (vide : à préciser)");
    expect(unit.value).toBe("");

    fireEvent.change(label, { target: { value: "Plinthes bois" } });
    expect(unit.value).toBe("ml");
    expect(unit).toHaveAccessibleDescription("Proposée d'après le nom");
    fireEvent.change(label, { target: { value: "Carrelage grès" } });
    expect(unit.value).toBe("m²");
    // Two families, or none: the field stays empty, as without a proposal.
    fireEvent.change(label, { target: { value: "Peinture des portes" } });
    expect(unit.value).toBe("");
    expect(screen.queryByTestId("poste-manuel-unite-proposee")).toBeNull();

    // A unit the member gives is never replaced, even by a name that says another.
    fireEvent.change(label, { target: { value: "Radiateur" } });
    expect(unit.value).toBe("u");
    fireEvent.change(unit, { target: { value: "ens" } });
    fireEvent.change(label, { target: { value: "Tube cuivre" } });
    expect(unit.value).toBe("ens");
    expect(screen.queryByTestId("poste-manuel-unite-proposee")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter au métré" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]!.body).toEqual(expect.objectContaining({ label: "Tube cuivre", expected_unit: "ens" }));
  });

  it("keeps a quick unit chosen before the name", async () => {
    stub(false, []);
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    const label = await screen.findByLabelText("Désignation du poste");
    fireEvent.click(within(screen.getByRole("group", { name: "Unités rapides" })).getByRole("button", { name: "Ft" }));
    fireEvent.change(label, { target: { value: "Béton de propreté" } });
    expect(screen.getByLabelText<HTMLInputElement>("Unité (vide : à préciser)").value).toBe("Ft");
  });

  it("on a plan, fills the unit the name says over « u »: a length can be drawn, a name that says nothing keeps « u »", async () => {
    stub(true, []);
    openOnPlan();
    const create = await screen.findByRole("button", { name: "Créer et mesurer" });
    const label = screen.getByLabelText("Désignation du poste");
    const unit = screen.getByLabelText<HTMLInputElement>("Unité (vide : à préciser)");
    expect(unit.value).toBe("u");
    // The estimator's gesture: the name typed in one go on a plan.
    fireEvent.change(label, { target: { value: "Tuyauterie PVC EU Ø125" } });
    expect(unit.value).toBe("ml");
    expect(unit).toHaveAccessibleDescription("Proposée d'après le nom");
    expect(create).toBeEnabled();
    expect(screen.getByRole("button", { name: "Longueur" })).toHaveAttribute("aria-pressed", "true");
    for (const [name, expected] of [["Carrelage grès", "m²"], ["Béton", "m³"], ["Lavabo", "u"], ["Peinture des portes", "u"]] as const) {
      fireEvent.change(label, { target: { value: name } });
      expect(unit.value).toBe(expected);
    }
    // A name that says no family, or two, gives the plan's default back: counted, pointed.
    expect(screen.queryByTestId("poste-manuel-unite-proposee")).toBeNull();
    expect(create).toBeEnabled();
  });

  it("exposes the technical fields in one disclosure on the plan", async () => {
    const user = userEvent.setup();
    stub(true, []);
    openOnPlan();
    await user.click(await screen.findByRole("button", { name: /^Précisions ·/ }));
    expect(screen.getByRole("textbox", { name: "Réseau" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Matière" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Diamètre" })).toBeVisible();
  });

  it("follows the name while the member only visits the unit at the keyboard, and never replaces a unit they typed", async () => {
    const user = userEvent.setup();
    stub(true, []);
    openOnPlan();
    await screen.findByRole("button", { name: "Créer et mesurer" });
    const label = screen.getByLabelText("Désignation du poste");
    const unit = screen.getByLabelText<HTMLInputElement>("Unité (vide : à préciser)");
    await user.click(label);
    await user.type(label, "Tuyauterie PVC EU Ø125");
    expect(unit.value).toBe("ml");
    await user.click(screen.getByText(/^Précisions ·/));
    await user.click(unit);
    expect(unit).toHaveFocus();
    expect(unit.value).toBe("ml");
    expect(unit).toHaveAccessibleDescription("Proposée d'après le nom");
    // Back to the name without choosing: the proposal still follows it.
    await user.click(label);
    await user.clear(label);
    await user.type(label, "Lavabo");
    expect(unit.value).toBe("u");
    await user.clear(label);
    await user.type(label, "Goulotte");
    expect(unit.value).toBe("ml");
    // Typed in the field, the unit is the member's: no name moves it again.
    await user.clear(unit);
    await user.type(unit, "ens");
    expect(unit.value).toBe("ens");
    expect(screen.queryByTestId("poste-manuel-unite-proposee")).toBeNull();
    await user.click(label);
    await user.clear(label);
    await user.type(label, "Carrelage grès");
    expect(unit.value).toBe("ens");
  });

  it.each([["Longueur", "m"], ["Surface", "m²"], ["Pièce", "u"]])("creates %s on the current plan in a single request", async (kind, unit) => {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    stub(true, posted);
    const created = openOnPlan();
    const create = await screen.findByRole("button", { name: "Créer et mesurer" });
    fireEvent.click(screen.getByRole("button", { name: kind }));
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "Tube fictif" } });
    fireEvent.click(create);
    fireEvent.click(create);
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([{ url: `/api/affaires/${PROJECT_ID}/takeoff/manual-postes`,
      body: expect.objectContaining({ job_id: JOB, label: "Tube fictif", unit }) }]);
  });

  it("offers a similar manual item and reuses an exact match without making a duplicate", async () => {
    const posted: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted.push({ url: String(input), body: JSON.parse(String(init.body)) });
        return Response.json({ ok: true, data: { item_id: ITEM_1, answer_id: ANSWER, list_revision: 3, replayed: true } });
      }
      if (String(input).includes("?analyse=")) return Response.json({ ok: true, data: { allowed: true } });
      return Response.json(snapshot({ items: ["ECS cuisine 18", "ecs cui 18 essai", "ECS cuisine 22"].map((label, index) =>
        ({ id: index ? ITEM_2 + index : ITEM_1, label, expectedUnit: "ml", origin: { kind: "manual" } })) }));
    }));
    const done = openOnPlan();
    const create = await screen.findByRole("button", { name: "Créer et mesurer" });
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "ECS cuisine Ø18" } });
    expect(screen.getByText(/2 postes proches/)).toBeVisible();
    expect(screen.queryByText(/cuisine 22/)).toBeNull();
    expect(create).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /ECS cuisine 18.*Utiliser/ }));
    await waitFor(() => expect(done).toHaveBeenCalledWith({ itemId: ITEM_1, answerId: ANSWER, label: "ECS cuisine 18" }));
    expect(posted).toEqual([{ url: `/api/affaires/${PROJECT_ID}/takeoff/manual-postes/${ITEM_1}`,
      body: { expected_revision: 3, job_id: JOB } }]);
  });

  it("offers a poste of the DPGF by its name, whether or not this plan's analysis read it, and never adds a second one", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("?analyse=")
      ? Response.json({ ok: true, data: { allowed: true } })
      : Response.json(snapshot({ items: [{ id: ITEM_1, label: "Vanne de coupure", expectedUnit: "u", origin: { kind: "dpgf" } }] }))));
    openOnPlan();
    const create = await screen.findByRole("button", { name: "Créer et mesurer" });
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "vanne de coupure" } });
    expect(screen.getByRole("button", { name: /Vanne de coupure.*Utiliser/ })).toBeVisible();
    expect(screen.getByText(/Ce poste existe déjà/)).toBeVisible();
    expect(create).toBeDisabled();
  });

  it("tells apart the postes of the same name that several buildings of the DPGF hold", async () => {
    const inBuilding = (id: string, building: string) => ({ id, label: "Tube cuivre 22", expectedUnit: "m", origin: { kind: "dpgf" },
      sections: [{ id: `${id}-1`, title: building }, { id: `${id}-2`, title: "Eau froide" }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("?analyse=")
      ? Response.json({ ok: true, data: { allowed: true } })
      : Response.json(snapshot({ items: [inBuilding(ITEM_1, "Bâtiment A"), inBuilding(ITEM_2, "Bâtiment B")] }))));
    openOnPlan();
    await screen.findByRole("button", { name: "Créer et mesurer" });
    fireEvent.click(screen.getByRole("button", { name: "Longueur" }));
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "Tube cuivre 22" } });
    expect(screen.getByRole("button", { name: /Bâtiment A \/ Eau froide.*Utiliser/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /Bâtiment B \/ Eau froide.*Utiliser/ })).toBeVisible();
  });

  it("says in one line why a plan without a published analysis only adds to the list", async () => {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    stub(false, posted);
    openOnPlan();
    expect(await screen.findByTestId("poste-manuel-liste-seule"))
      .toHaveTextContent("Retrouvez-le dans « Toute l’affaire ».");
    expect(screen.queryByRole("button", { name: "Créer et mesurer" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "Siphon de sol" } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter à la liste de l’affaire" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]!.url).toBe(`/api/affaires/${PROJECT_ID}/takeoff/item-list/items`);
  });
  it("asks again after a conflict and stops offering « Créer et mesurer » once the plan no longer takes the poste", async () => {
    let allowed = true;
    const posted: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "GET") {
        return url.includes("/takeoff/manual-postes?analyse=") ? Response.json({ ok: true, data: { allowed } }) : Response.json(snapshot());
      }
      posted.push(url);
      allowed = false;
      return Response.json({ ok: false, error: { code: "TAKEOFF_MANUAL_POSTE_SUPERSEDED",
        message: "Une lecture plus récente de ce plan existe : ajoutez le poste depuis la dernière analyse du plan." } }, { status: 409 });
    }));
    const onCreated = openOnPlan();
    const create = await screen.findByRole("button", { name: "Créer et mesurer" });
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "Siphon de sol" } });
    fireEvent.click(create);
    expect(await screen.findByTestId("poste-manuel-liste-seule")).toBeInTheDocument();
    expect(await screen.findByText("Une lecture plus récente de ce plan existe : ajoutez le poste depuis la dernière analyse du plan."))
      .toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Créer et mesurer" })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Désignation du poste").value).toBe("Siphon de sol");
    expect(posted).toEqual([`/api/affaires/${PROJECT_ID}/takeoff/manual-postes`]);
    expect(onCreated).not.toHaveBeenCalled();
  });
});
