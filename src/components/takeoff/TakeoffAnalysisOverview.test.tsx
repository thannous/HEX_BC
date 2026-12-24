import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TakeoffAnalysisSettings } from "@/lib/takeoff/analysis-settings-contract";
import { TAKEOFF_ANALYSIS_PARAM } from "@/lib/takeoff/atelier-proof";
import { fixtureTakeoffPaymentOptions, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";
import type { TakeoffRequestActivity } from "@/lib/takeoff/request-activity-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import {
  FIXTURE_PROJECT,
  fixtureActivityJob,
  fixtureRequest,
  fixtureThreePlans,
  fixtureUnit,
} from "@/lib/takeoff/request-activity.test-fixtures";

// The settings answer the read keeps, stamped with its analysis; `of` set: an answer kept from another analysis.
const settings = vi.hoisted(() => ({ value: undefined as unknown, of: undefined as string | undefined }));
vi.mock("swr", () => ({ default: (key: readonly string[] | null) => ({
  data: settings.value === undefined || !key ? undefined : { of: settings.of ?? `${key[3]}:${key[4]}`, settings: settings.value },
  error: undefined, mutate: vi.fn(),
}) }));
const assume = vi.hoisted(() => vi.fn());
const readPayment = vi.hoisted(() => vi.fn());
const cancelLaunch = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ assumeTakeoffLaunchRequestAction: assume,
  readTakeoffPaymentOptionsAction: readPayment, cancelTakeoffLaunchRequestAction: cancelLaunch }));
let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => searchParams }));

import { TakeoffAnalysisOverview } from "./TakeoffAnalysisOverview";

const ITEM = "70000000-0000-4000-8000-000000000001";
const JOB = "60000000-0000-4000-8000-00000000000a";

function reviewSettings(review: TakeoffAnalysisSettings["review"]): TakeoffAnalysisSettings {
  return { methods: [], models: [], engines: ["Moteur fictif"], review, reviewUnavailable: false, list: null };
}

// The latest reading (three plans, A ready) and an older one, closed with a failure.
const latest = fixtureThreePlans();
const older = fixtureRequest([fixtureUnit("d", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
  [fixtureActivityJob("d")], { id: "30000000-0000-4000-8000-000000000002", createdAt: "2026-11-20T09:00:00.000Z",
    state: "closed", outcome: "failure", closedAt: "2026-11-20T09:10:00.000Z" });

function renderOverview(reviewLeads?: boolean) {
  return render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={latest}
    history={[older]} standaloneJobs={[]}
    canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} reviewLeads={reviewLeads} />);
}

beforeEach(() => {
  searchParams = new URLSearchParams();
  settings.of = undefined;
  settings.value = reviewSettings({ measured: 1, pending: 2, notMeasured: 1, points: [
    { id: "p1", label: "Lavabo fictif", quantity: 3, unit: "u", reason: "Quantité à confirmer",
      target: { kind: "item", itemId: ITEM, jobId: JOB } },
  ] });
});

afterEach(cleanup);

describe("TakeoffAnalysisOverview", () => {
  it("links to the preserved takeoff rules from the method sheet", async () => {
    renderOverview();
    fireEvent.click(screen.getByRole("button", { name: "Voir la méthode du métré" }));
    expect(await screen.findByRole("link", { name: "Consulter les règles du métré" })).toHaveAttribute("href",
      "https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/metier/regles-metre.md");
  });

  it("says the measured items as « measured / total », with a progress for assistive tech and the same sentence", () => {
    renderOverview();
    const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
    expect(within(reading).getByText("Postes mesurés")).toBeInTheDocument();
    expect(within(reading).getByText("1 / 4")).toBeInTheDocument();
    const progress = within(reading).getByRole("progressbar", { name: "Postes mesurés" });
    expect(progress).toHaveAttribute("value", "1");
    expect(progress).toHaveAttribute("max", "4");
    expect(within(reading).getByRole("status")).toHaveTextContent("1 mesuré · 2 à vérifier · 1 non mesuré");
    expect(within(reading).getByText("Moteur IA")).toBeInTheDocument();
  });

  // Whether « Ouvrir la revue » is the page's one ink button (reviewLeads) or steps back to an outline is said by colour and
  // fill only: the browser look checks it. Here, what each control is called, where it leads, and what the points say.
  it("opens the reading's review from « Ouvrir la revue », and every point from the points' link, whichever leads", () => {
    for (const leads of [true, false]) {
      renderOverview(leads);
      expect(screen.getByRole("link", { name: "Ouvrir la revue de cette lecture" })).toHaveAttribute("href",
        takeoffReviewHref({ projectId: FIXTURE_PROJECT, jobId: JOB, versionId: null }));
      const points = screen.getByRole("region", { name: "Postes à vérifier" });
      expect(within(points).getByRole("link", { name: /^Voir tous les points/ })).toBeVisible();
      // How many points wait is said in words beside them, not only by the tag's colour.
      expect(within(points).getByText("2 points à traiter")).toBeVisible();
      const row = within(points).getByRole("row", { name: /Lavabo fictif/ });
      expect(within(row).getByRole("cell", { name: "3 u" })).toBeInTheDocument();
      expect(within(row).getByText("Quantité à confirmer")).toBeVisible();
      cleanup();
    }
  });

  it("says in each entry of the history how many plans the reading read", () => {
    renderOverview();
    const [first, second] = within(screen.getByRole("region", { name: "Historique" })).getAllByRole("button");
    expect(first).toHaveTextContent("· 3 plans");
    expect(second).toHaveTextContent("· 1 plan");
    expect(second).not.toHaveTextContent("· 1 plans");
  });

  it("lists the history beside the reading, the shown reading pressed, and selects another in the address", () => {
    const replace = vi.spyOn(window.history, "replaceState");
    renderOverview();
    const history = screen.getByRole("region", { name: "Historique" });
    const [first, second] = within(history).getAllByRole("button");
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "false");
    expect(second).toHaveTextContent("Échouée");
    fireEvent.click(second);
    expect(String(replace.mock.calls.at(-1)?.[2])).toContain(`${TAKEOFF_ANALYSIS_PARAM}=request%3A${older.id}`);
    replace.mockRestore();
  });

  it("falls back to the plans read when the reading has no review yet", () => {
    settings.value = reviewSettings(null);
    renderOverview();
    const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
    expect(within(reading).getByText("1 / 3")).toBeInTheDocument();
    expect(within(reading).getByRole("progressbar", { name: "Plans lus" })).toHaveAttribute("max", "3");
  });
});

describe("TakeoffAnalysisOverview, a reading of the list in the affaire's page", () => {
  it("says the plans read once, whether or not its settings are read yet", () => {
    for (const read of [undefined, reviewSettings(null)]) {
      settings.value = read;
      render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={{ ...latest, order: "item_list" }}
        history={[older]} standaloneJobs={[]} canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} compact />);
      const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
      expect(within(reading).getByText("Résultats de la lecture IA")).toBeInTheDocument();
      expect(within(reading).getAllByText("Plans lus")).toHaveLength(1);
      expect(within(reading).getByText("1 / 3")).toBeInTheDocument();
      cleanup();
    }
  });
});

describe("TakeoffAnalysisOverview, while it reads", () => {
  it("says it is busy while the reading's settings are read, and holds its parts in their places", () => {
    settings.value = undefined;
    renderOverview();
    const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
    expect(reading).toHaveAttribute("aria-busy", "true");
    expect(within(reading).getByText("Chargement des réglages…")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Postes à vérifier" })).toHaveAttribute("aria-busy", "true");
  });

  it("never says another analysis's settings under the reading picked in the history", () => {
    // What the read still holds while the picked reading's settings are read: the previous reading's answer.
    settings.of = "request:another-analysis";
    renderOverview();
    const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
    expect(reading).toHaveAttribute("aria-busy", "true");
    expect(within(reading).getByText("Chargement des réglages…")).toBeInTheDocument();
    expect(within(reading).queryByText("1 / 4")).toBeNull();
    expect(within(reading).queryByText("Moteur fictif")).toBeNull();
  });

  it("keeps the previous view's reading busy and inert, its review no longer leading", () => {
    render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={latest} history={[older]}
      standaloneJobs={[]} canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} busy />);
    // Named as being read, never as the destination: the keyboard may be sent there after a change of view.
    const reading = screen.getByRole("region", { name: "Chargement de la lecture…" });
    expect(reading).toHaveAttribute("aria-busy", "true");
    const review = within(reading).getByRole("link", { name: /^Ouvrir la revue/ });
    expect(review.closest("[inert]")).not.toBeNull();
    // Not the page's one ink button: the reading of a view the member left is not what to do now.
    expect(review.className).not.toContain("bg-action-primary");
    // Its heading stays reachable: the keyboard sent there after a change of view stays there.
    expect(within(reading).getByRole("heading", { name: "Chargement de la lecture…" }).closest("[inert]")).toBeNull();
    // The history it shows is kept too: dimmed, busy, its entries inert.
    const history = screen.getByRole("region", { name: "Historique" });
    expect(history).toHaveAttribute("aria-busy", "true");
    for (const entry of within(history).getAllByRole("button")) expect(entry.closest("[inert]")).not.toBeNull();
  });

  it("holds the room of the reading before any reading is read, the same heading then naming it", () => {
    const { rerender } = render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={null}
      history={[]} standaloneJobs={[]} canManageTemplate={false} pageControls={null} loading paginatedHistory={false} />);
    const heading = screen.getByRole("heading", { name: "Lecture" });
    expect(screen.getByRole("region", { name: "Lecture" })).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("Aucune analyse enregistrée.")).toBeNull();
    rerender(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={latest} history={[older]}
      standaloneJobs={[]} canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} />);
    expect(screen.getByRole("heading", { name: "Lecture du 21 novembre" })).toBe(heading);
  });
});

describe("TakeoffAnalysisOverview, a reading launched but not started", () => {
  // Launched on 8 December, waiting for its items: no unit, no analysis yet.
  const waiting = fixtureRequest(null, [], { createdAt: "2026-12-08T09:00:00.000Z", state: "blocked",
    reason: { code: "ITEM_LIST_TO_PREPARE", message: "Validez la liste des postes depuis les plans." } });
  const preparation = { plans: "11 plans", measures: "Comptages et longueurs", method: "Échelles des feuilles · quantité incertaine signalée",
    scope: "Tous les ouvrages des plans retenus", items: null, points: "2 réponses retenues · 1 réserve",
    waiting: "Démarre dès que les postes sont choisis." };
  const renderWaiting = () => render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={waiting}
    history={[]} standaloneJobs={[]} canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} />);

  it("says what its preparation will read, and why it waits", () => {
    settings.value = { ...reviewSettings(null), engines: [], preparation };
    renderWaiting();
    const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
    expect(within(reading).getByText("Non démarrée")).toBeVisible();
    const facts = within(reading).getAllByRole("definition").map((value) => value.textContent);
    const terms = within(reading).getAllByRole("term").map((term) => term.textContent);
    expect(Object.fromEntries(terms.map((term, index) => [term, facts[index]]))).toMatchObject({
      "Plans retenus": "11 plans", Mesures: "Comptages et longueurs", Méthode: "Échelles des feuilles · quantité incertaine signalée",
      Périmètre: "Tous les ouvrages des plans retenus", Points: "2 réponses retenues · 1 réserve",
    });
    expect(within(reading).getByRole("status")).toHaveTextContent("Démarre dès que les postes sont choisis.");
    expect(within(reading).queryByText(/Non renseignée|Aucun gabarit renseigné|Périmètre non renseigné/)).toBeNull();
  });

  it("leads each value still to choose to the step of the preparation that holds it", () => {
    settings.value = { ...reviewSettings(null), engines: [], preparation: { ...preparation, plans: null, method: null, points: null } };
    renderWaiting();
    const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
    // Each missing value is its action alone.
    expect(within(reading).queryByText("À choisir")).toBeNull();
    const step = (name: string) => within(reading).getByRole("link", { name }).getAttribute("href");
    const href = (etape: string) => `/dashboard/affaires/${FIXTURE_PROJECT}?view=takeoff&metreOptions=1&metreEtape=${etape}#metre`;
    expect(step("Choisir les plans")).toBe(href("plans"));
    expect(step("Choisir la méthode")).toBe(href("quantities"));
    expect(step("Choisir les postes")).toBe(href("postes"));
    expect(step("Répondre aux points")).toBe(href("questions"));
  });

  it("offers to cancel the launch to a member who may, after one confirmation, then reads the affaire again", async () => {
    settings.value = { ...reviewSettings(null), engines: [], preparation };
    const onChanged = vi.fn();
    cancelLaunch.mockReset().mockResolvedValue({ ok: true, data: { outcome: "canceled", message: "Lancement annulé." } });
    const { unmount } = renderWaiting();
    expect(screen.queryByRole("button", { name: "Annuler ce lancement" })).toBeNull();
    unmount();
    settings.value = { ...reviewSettings(null), engines: [], preparation: { ...preparation, canCancel: true } };
    render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={waiting} history={[]}
      standaloneJobs={[]} canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} onChanged={onChanged} />);
    const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
    fireEvent.click(within(reading).getByRole("button", { name: "Annuler ce lancement" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Annuler ce lancement ?" });
    expect(cancelLaunch).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Annuler ce lancement" }));
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(cancelLaunch).toHaveBeenCalledExactlyOnceWith({ projectId: FIXTURE_PROJECT, requestId: waiting.id });
  });

  it("says a launch canceled before it started as canceled in the history, never as failed", () => {
    settings.value = { ...reviewSettings(null), engines: [] };
    const canceled = fixtureRequest(null, [], { createdAt: "2026-12-08T09:00:00.000Z", state: "superseded",
      reason: { code: "CANCELED_BY_MEMBER", message: "Lancement annulé par vous avant son démarrage. Le métré se relance depuis ses options." } });
    render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={canceled} history={[older]}
      standaloneJobs={[]} canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} />);
    const history = screen.getByRole("region", { name: "Historique" });
    const entries = within(history).getAllByRole("button").map((entry) => entry.textContent);
    expect(entries[0]).toContain("Annulée");
    expect(entries[0]).not.toMatch(/Échouée|Remplacée/);
  });

  // The Métrés section of the affaire shows the request through its reading card alone: the gesture the database allows
  // this member is under why it waits, worded for the source it will use. The full page keeps it in its request panel.
  describe("held until a member resumes it", () => {
    const NOT_CONNECTED = "Forfait ChatGPT non connecté. Connectez-le dans Mon profil, puis reprenez avec votre forfait.";
    const held: TakeoffRequestActivity = { ...waiting, reason: { code: "CHATGPT_NOT_CONNECTED", message: NOT_CONNECTED },
      action: { kind: "resume", label: "Reprendre avec mon forfait", mandateRevision: 7 } };
    const renderHeld = (onRequestChanged?: () => void, current = held) => render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT}
      viewerKey="tenant:member" current={current} history={[]} standaloneJobs={[]} canManageTemplate={false} pageControls={null}
      loading={false} paginatedHistory={false} onRequestChanged={onRequestChanged} />);
    beforeEach(() => {
      assume.mockReset().mockResolvedValue({ ok: true, data: {} });
      readPayment.mockReset().mockResolvedValue(fixtureTakeoffPaymentOptions());
      settings.value = { ...reviewSettings(null), engines: [], preparation: { ...preparation, waiting: NOT_CONNECTED } };
    });

    it("resumes with the key from the reading card, its reason naming no plan to resume with", async () => {
      const onRequestChanged = vi.fn();
      renderHeld(onRequestChanged);
      const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
      const resume = await within(reading).findByRole("button", { name: "Reprendre avec ma clé API" });
      // The payment settings may still be loading (their own status) when the gesture shows: wait for them.
      await waitFor(() => {
        expect(within(reading).getByRole("status")).toHaveTextContent("Réglages IA disponibles");
        expect(within(reading).getByText(/Plafond pour les lectures reprises.*25.*US/)).toBeVisible();
      });
      await waitFor(() => expect(resume).toBeEnabled());
      await act(async () => { fireEvent.click(resume); });
      expect(assume).toHaveBeenCalledWith(expect.objectContaining({ projectId: FIXTURE_PROJECT, requestId: held.id, seenRevision: 7, action: "resume" }));
      expect(onRequestChanged).toHaveBeenCalled();
    });

    it("keeps the plan's wording and gesture for a member who resumes with their plan", async () => {
      readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
      renderHeld(vi.fn());
      const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
      expect(await within(reading).findByRole("button", { name: "Reprendre avec mon forfait" })).toBeVisible();
      // The payment settings may still be loading (their own status) when the gesture shows: wait for the one status left.
      await waitFor(() => expect(within(reading).getByRole("status")).toHaveTextContent("Réglages IA disponibles"));
    });

    it("says the reason and its gesture even before the reading's settings answer", async () => {
      settings.value = undefined;
      renderHeld(vi.fn());
      const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
      expect(await within(reading).findByRole("button", { name: "Reprendre avec ma clé API" })).toBeVisible();
      expect(within(reading).queryByText("Aucun résultat disponible")).toBeNull();
    });

    it("says the request's reason as read with its gesture, not the settings' sentence of before", async () => {
      const fresh = "Le modèle choisi n’est plus proposé par votre forfait.";
      renderHeld(vi.fn(), { ...held, reason: { code: "CHATGPT_MODEL_MISSING", message: fresh } });
      const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
      await within(reading).findByRole("button", { name: "Reprendre avec ma clé API" });
      await waitFor(() => expect(within(reading).getByRole("status")).toHaveTextContent(fresh));
      expect(within(reading).queryByText(/ChatGPT non connecté/)).toBeNull();
    });

    it("sends a member away from the connected Mac to it, without a gesture", () => {
      readPayment.mockResolvedValue(NO_PAYMENT_OPTIONS);
      renderHeld(vi.fn(), { ...held, action: { kind: "open_mac", label: null, mandateRevision: 7 } });
      const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
      expect(within(reading).getByText("Ouvrez MergeOne sur le Mac connecté pour reprendre ce métré avec votre forfait.")).toBeVisible();
      expect(within(reading).queryByRole("button", { name: /Reprendre/ })).toBeNull();
    });

    it("leaves the gesture to the request panel where the page shows one", () => {
      renderHeld();
      const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
      expect(within(reading).getByRole("status")).toHaveTextContent(NOT_CONNECTED);
      expect(within(reading).queryByRole("button", { name: /Reprendre/ })).toBeNull();
      expect(readPayment).not.toHaveBeenCalled();
    });
  });

  it("has no « Postes » row when the reading reads no list", () => {
    const free: Partial<typeof preparation> = { ...preparation };
    delete free.items;
    settings.value = { ...reviewSettings(null), engines: [], preparation: free };
    renderWaiting();
    const reading = screen.getByRole("region", { name: "Lecture du 8 décembre" });
    expect(within(reading).getByText("Plans retenus")).toBeInTheDocument();
    expect(within(reading).queryByText("Postes")).toBeNull();
    expect(within(reading).queryByRole("link", { name: "Choisir les postes" })).toBeNull();
  });

  it("keeps today's facts once the reading has an analysis", () => {
    renderOverview();
    const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
    expect(within(reading).getByText("Gabarit")).toBeInTheDocument();
    expect(within(reading).queryByText("Mesures")).toBeNull();
  });
});
