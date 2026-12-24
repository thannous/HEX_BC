import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildEstimateOutline, type EstimateOutline, type OutlineObservation } from "@/lib/takeoff/estimate-outline";
import { OutlineDialog, TakeoffEstimateOutline } from "./TakeoffEstimateOutline";

const { read, edit, feed } = vi.hoisted(() => ({ read: vi.fn(), edit: vi.fn(), feed: { check: 1, marker: "same", refused: false } }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-estimate-outline", () => ({
  readEstimateOutlineAction: read, editEstimateOutlineAction: edit,
}));
vi.mock("./useTakeoffActivityFeed", () => ({ useTakeoffActivityFeed: () => feed, viewerOfKey: () => ({}) }));

const target = { kind: "request" as const, id: "request" };
const origin: OutlineObservation = { id: "a", itemId: null, label: "Vanne V1", unit: "u", quantity: 3, fileId: "plan",
  name: "RDC.pdf", category: "Plomberie › Eau", page: 2, note: null, stage: "first" };
function answer(rows: OutlineObservation[], extra: Partial<EstimateOutline> = {}) {
  const data: EstimateOutline = { ...buildEstimateOutline({ observations: rows, postes: [], estimate: [] }),
    canEdit: true, revision: 0, live: true, limited: false, interrupted: false, ...extra };
  read.mockResolvedValue({ ok: true, data });
  return data;
}
function view(viewerKey = "tenant:member") {
  return <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <TakeoffEstimateOutline projectId="p" viewerKey={viewerKey} target={target} />
  </SWRConfig>;
}
const click = async (name: RegExp) => fireEvent.click(await screen.findByRole("button", { name }));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  read.mockReset();
  edit.mockReset();
  feed.refused = false;
  feed.marker = "same";
});

describe("Structure consultable en cours d’analyse", () => {
  it("garde les chapitres regroupés ouverts quand une notification ouvre un autre sous-chapitre", async () => {
    const data = answer([origin, { ...origin, id: "b", label: "Interrupteur", category: "Électricité › Appareillage" }]);
    const first = data.sections.find(s => s.title === "Plomberie")!;
    const other = data.sections.find(s => s.title === "Électricité")!;
    data.aliases = { oldRoot: first.key, oldChild: first.children[0].key };
    sessionStorage.setItem("mergeone:outline:tenant:member:p:request:request", JSON.stringify({ shown: true, keys: ["oldRoot", "oldChild"] }));
    other.children[0].dialogue = { pending: 1, questions: [{ job: "job", key: "question", work: "Interrupteur",
      question: "Le conserver ?", page: 1, file: "plan", source: "RDC.pdf" }] };
    render(<SWRConfig value={{ provider: () => new Map() }}>
      <OutlineDialog name="Affaire fictive" close={() => {}} projectId="p" viewerKey="tenant:member" target={target} questionKey="question" />
    </SWRConfig>);
    expect(await screen.findByLabelText("Votre réponse")).toBeVisible();
    expect(screen.getByText("Vanne V1")).toBeVisible();
  });

  it("ouvre la question ciblée, conserve le texte pendant le contrôle et replie la réponse enregistrée", async () => {
    const data = answer([origin]);
    const section = data.sections[0].children[0];
    const q = { job: "job", key: "question", work: "Lavabo LV-A2", question: "Le conserver ?", page: 2,
      file: "plan", source: "RDC.pdf", zone: "Vestiaires" };
    section.dialogue = { pending: 1, questions: [q] };
    const inbox = () => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <OutlineDialog name="Affaire fictive" close={() => {}} projectId="p" viewerKey="tenant:member" target={target} questionKey={q.key} />
    </SWRConfig>;
    const page = render(inbox());
    const field = await screen.findByLabelText("Votre réponse");
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.getByText("RDC.pdf · p. 2 · Vestiaires")).toBeVisible();
    const text = "Remplacer le joint du lavabo.";
    fireEvent.change(field, { target: { value: "Conserver l’existant" } });
    const choice = screen.getByRole("combobox", { name: "Dans la structure" });
    expect(choice).toHaveValue("note");
    fireEvent.change(field, { target: { value: "Remplacer le joint." } });
    expect(choice).toHaveValue("replace");
    fireEvent.change(choice, { target: { value: "note" } });
    fireEvent.change(field, { target: { value: text } });
    const after = structuredClone(data);
    after.live = false;
    after.sections[0].children[0].lines[0].origins[0].stage = "published";
    read.mockResolvedValue({ ok: true, data: after });
    feed.check++;
    page.rerender(inbox());
    expect(await screen.findByText("Relevé publié")).toBeVisible();
    expect(field).toHaveValue(text);
    expect(choice).toHaveValue("note");
    const done = structuredClone(after);
    done.sections[0].children[0].dialogue = { pending: 0, questions: [{ ...q, answer: { text, delivered: false } }] };
    edit.mockResolvedValue({ ok: true, data: done });
    await click(/^Répondre$/);
    expect(await screen.findByText("Répondu")).toBeVisible();
    expect(edit).toHaveBeenCalledExactlyOnceWith("p", target, "tenant:member", 0,
      { kind: "answer", key: section.key, question: q.key, text, decision: "note" });
    await click(/^Lavabo LV-A2/);
    expect(screen.getByText(text)).toBeVisible();
    expect(screen.getByText("Décision enregistrée")).toBeVisible();
    expect(screen.queryByText("À mesurer")).toBeNull();
  });

  it("affiche le point de blocage et ne propose la reprise que sur une mesure disponible", async () => {
    const stop = { job: "failed", name: "RDC.pdf", work: "Vanne V1", page: 2, reason: "Unité absente ou invalide", canResume: true };
    answer([{ ...origin, note: "Non contrôlé" }], { live: false, interrupted: true, controls: [stop] });
    const page = render(view());
    await click(/^Structure du devis/);
    await click(/^Tout déplier/);
    expect(screen.getByText("Contrôle interrompu · RDC.pdf · p. 2")).toBeVisible();
    expect(screen.getByText("Vanne V1 · Unité absente ou invalide")).toBeVisible();
    expect(screen.getByText("Non contrôlé")).toBeVisible();
    expect(screen.queryByText(/plans interrompus/)).toBeNull();
    expect(screen.getByRole("link", { name: "Reprendre le contrôle" })).toHaveAttribute("href",
      "/dashboard/affaires/p/takeoff?relirePlan=failed&reprendre=1");
    answer([origin], { live: false, interrupted: true, controls: [{ ...stop, canResume: false }] });
    feed.marker = "unavailable";
    page.rerender(view());
    await waitFor(() => expect(screen.queryByRole("link", { name: "Reprendre le contrôle" })).toBeNull());
  });

  it("suit le flux existant, conserve le sous-chapitre à la navigation et remplace les relevés intermédiaires", async () => {
    answer([origin]);
    const page = render(view());
    expect(read).not.toHaveBeenCalled();
    await click(/^Structure du devis/);
    await click(/^Plomberie/);
    await click(/^Eau/);
    expect(screen.getByText("Contrôle en attente")).toBeVisible();
    const later = { ...origin, id: "b", label: "Tube PVC", unit: "ml" };
    answer([{ ...origin, stage: "controlled", note: "Écart au contrôle · 4 u" }, later]);
    feed.check++;
    page.rerender(view());
    expect(await screen.findByText("Tube PVC")).toBeVisible();
    expect(screen.getByText("Écart au contrôle · 4 u")).toBeVisible();
    expect(screen.getAllByText("Vanne V1")).toHaveLength(1);
    expect(screen.getAllByText("Contrôle en attente")).toHaveLength(1);
    expect(JSON.stringify(sessionStorage)).not.toMatch(/Plomberie|Tube PVC|RDC.pdf|Vanne/);
    page.unmount();
    answer([{ ...origin, stage: "published", quantity: 2 }], { live: false, interrupted: true });
    const back = render(view());
    expect(await screen.findByText("2 u")).toBeVisible();
    expect(screen.getByText(/Lecture incomplète/)).toBeVisible();
    const calls = read.mock.calls.length;
    feed.check++;
    back.rerender(view());
    expect(read).toHaveBeenCalledTimes(calls);
    answer([later], { live: true });
    feed.marker = "retry";
    back.rerender(view());
    expect(await screen.findByText("Tube PVC")).toBeVisible();
    expect(screen.queryByText("2 u")).toBeNull();
    feed.refused = true;
    back.rerender(view());
    expect(screen.queryByText("Tube PVC")).toBeNull();
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("ne donne aucune commande à un lecteur et ne restaure rien pour un autre membre", async () => {
    answer([origin], { canEdit: false });
    const page = render(view());
    await click(/^Structure du devis/);
    await click(/^Tout déplier/);
    expect(screen.getByText("Vanne V1")).toBeVisible();
    expect(screen.queryByText("Déplacer")).toBeNull();
    expect(screen.queryByText("Ajouter un chapitre")).toBeNull();
    page.rerender(view("tenant:other"));
    await waitFor(() => expect(screen.queryByText("Vanne V1")).toBeNull());
    expect(edit).not.toHaveBeenCalled();
  });

  it("n’écrase pas une correction concurrente pendant la saisie", async () => {
    const data = answer([origin], { revision: 1 });
    render(view());
    await click(/^Structure du devis/);
    await click(/^Plomberie/);
    await click(/^Organiser Eau$/);
    fireEvent.change(screen.getByLabelText("Nom de la rubrique"), { target: { value: "Eau froide" } });
    edit.mockResolvedValueOnce({ ok: false, error: {
      status: 409, code: "CONFLICT", message: "Classement déjà modifié.", retryable: false,
    } });
    await click(/^Renommer$/);
    expect(await screen.findByText("Classement déjà modifié.")).toBeVisible();
    expect(edit).toHaveBeenCalledExactlyOnceWith("p", target, "tenant:member", 1,
      { kind: "rename", key: data.sections[0].children[0].key, title: "Eau froide" });
    expect(screen.getByLabelText("Nom de la rubrique")).toHaveValue("Eau froide");
  });
});
