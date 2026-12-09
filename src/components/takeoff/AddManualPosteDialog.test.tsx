import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import { AddManualPosteButton } from "@/components/takeoff/AddManualPosteDialog";

const PROJECT_ID = "7c1e0000-0000-4000-8000-000000000020";
const ITEM_1 = "11111111-1111-4111-8111-111111111111";
const ITEM_2 = "22222222-2222-4222-8222-222222222222";
const CREATED_ID = "33333333-3333-4333-8333-333333333333";

function snapshot(overrides: {
  canWrite?: boolean;
  revision?: number;
  currentNull?: boolean;
  items?: Array<{ id: string; label: string; sections?: Array<{ id: string; title: string }>; origin?: { kind?: string; intentId?: string | null } }>;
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
    expect(labelInput).toHaveFocus();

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

  it("shows clear notices when !canWrite or when current list is uninitialized", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(snapshot({ canWrite: false }))));
    const { unmount } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    expect(await screen.findByText("Lecture seule : seul un opérateur du métré peut ajouter un poste.")).toBeVisible();
    expect(screen.queryByLabelText("Désignation du poste")).toBeNull();
    unmount();

    vi.stubGlobal("fetch", vi.fn(async () => Response.json(snapshot({ currentNull: true }))));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste manuel" }));
    expect(await screen.findByText("La liste des postes de cette affaire n’est pas encore initialisée.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Ouvrir les métrés de l’affaire" })).toHaveAttribute(
      "href",
      `/dashboard/affaires/${PROJECT_ID}/takeoff`,
    );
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
