import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mounted as the app mounts them: the global SWR configuration (a 4 s deduping window).
import { APP_SWR_CONFIG } from "@/app/providers";

import { AffaireTakeoffZone } from "@/components/affaires/AffaireTakeoffZone";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import { takeoffActivityPace } from "@/lib/takeoff/activity-pace";
import { formatAffaireTakeoffZoneDate, type AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";
import { FIXTURE_KEY_CONNECTION, fixtureTakeoffPaymentOptions, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";

const { assume, cancel, read, dialog, payment, save, saveRegistration, toast } = vi.hoisted(() => ({
  assume: vi.fn(), cancel: vi.fn(), read: vi.fn(), dialog: vi.fn(), payment: vi.fn(), save: vi.fn(), saveRegistration: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({
  assumeTakeoffLaunchRequestAction: assume, cancelTakeoffLaunchRequestAction: cancel, readAffaireTakeoffZoneAction: read,
  readTakeoffPaymentOptionsAction: payment,
}));
vi.mock("@/components/affaires/LaunchMetreDialog", () => ({
  LaunchMetreDialog: (props: { open: boolean; asPage?: boolean; launchMode: { waiting?: { cancel?: ReactNode } }; launchRecovery?: ReactNode; launchTracking?: ReactNode;
    onRegisterSave?: (callback: typeof save | null) => void }) => {
    dialog(props);
    const { onRegisterSave } = props;
    useEffect(() => {
      onRegisterSave?.(saveRegistration());
      return () => onRegisterSave?.(null);
    }, [onRegisterSave]);
    return props.open && props.asPage ? <><p>Choisissez les documents</p>
      <section aria-label="Vérifier et lancer">{props.launchRecovery}{props.launchTracking}{props.launchMode.waiting?.cancel}</section></> : null;
  },
}));
vi.mock("@/components/affaires/BriefTakeoffPreparation", () => ({ BriefTakeoffPreparation: () => null }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    <a href={href} className={className}>{children}</a>,
}));

const projectId = "11111111-1111-4111-8111-111111111111";
const requestId = "33333333-3333-4333-8333-333333333333";
const TENANT = "44444444-4444-4444-8444-444444444444";
const OPERATOR = { tenantId: TENANT, userId: "55555555-5555-4555-8555-555555555551" };
const DIRECTOR = { tenantId: TENANT, userId: "55555555-5555-4555-8555-555555555552" };

function blocked(overrides: Partial<NonNullable<AffaireTakeoffZoneData["request"]>> = {}): AffaireTakeoffZoneData {
  return {
    active: true, canOperate: true, confirmedWithoutRequest: false, dossierChangedSinceAnalysis: null, latestJob: null, latestReview: null, latestEnd: null,
    unrequestedRunning: false, viewer: OPERATOR,
    request: { id: requestId, origin: "automatic", state: "blocked", mandateRevision: 4, reason: "MANDATE_REQUIRED", pieces: [],
      hasPayer: false, payerIsViewer: false, createdAt: "2026-11-21T08:00:00.000Z", admittedAt: null, closedAt: null, outcome: null,
      units: { expected: null, succeeded: 0, failed: 0, canceled: 0 }, action: "take_on", canStart: true, jobs: [], coverage: null,
      completionEventId: null, ...overrides },
  };
}

function ZoneWithNavigation(props: Omit<ComponentProps<typeof AffaireTakeoffZone>, "onOpenOptions">) {
  const [open, setOpen] = useState(false);
  return <AffaireTakeoffZone {...props} initialOptionsOpen={open} onOpenOptions={() => setOpen(true)} onOptionsClose={() => setOpen(false)} />;
}

function show(data: AffaireTakeoffZoneData, canOperate = true, onChanged = vi.fn(), condensed = false) {
  render(<SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
    <ZoneWithNavigation projectId={projectId} initialData={data} dossier="confirmed" planFileCount={1} canOperate={canOperate}
      currentVersion={null} availableVersions={[]} plansContext={null} onReviewBrief={vi.fn()} onOpenDocuments={vi.fn()}
      onAddDocuments={vi.fn()} onChanged={onChanged} condensed={condensed} />
  </SWRConfig>);
  return { onChanged };
}

// The zone as a member of the tenant sees it, in a browser whose SWR cache outlives the page (`cache`).
function showAs(viewer: { tenantId: string; userId: string }, data: AffaireTakeoffZoneData | null, cache: Map<string, unknown>,
  onView = true) {
  const profile = { id: viewer.userId, full_name: "Membre fictif", phone: null, job_title: null, work_email: null, role: "admin",
    ui_mode: "expert", tenant_id: viewer.tenantId, tenant_role: "engineer" } as unknown as UserProfile;
  const zone = (shown: boolean) => <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => cache as never }}>
    <UserProvider initialUserEmail="membre@example.test" initialProfile={profile}>
      <ZoneWithNavigation projectId={projectId} initialData={data} dossier="confirmed" planFileCount={1} canOperate
        currentVersion={null} availableVersions={[]} plansContext={null} onReviewBrief={vi.fn()} onOpenDocuments={vi.fn()}
        onAddDocuments={vi.fn()} onChanged={vi.fn()} onView={shown} />
    </UserProvider>
  </SWRConfig>;
  const view = render(zone(onView));
  return { ...view, setOnView: (shown: boolean) => view.rerender(zone(shown)) };
}

async function openPreparation(user = userEvent.setup()) {
  await user.click(screen.getByRole("button", { name: "Options du métré" }));
  return within(await screen.findByRole("region", { name: "Vérifier et lancer" }));
}

describe("AffaireTakeoffZone", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    read.mockImplementation(async () => ({ ok: true, data: blocked() }));
    payment.mockResolvedValue(NO_PAYMENT_OPTIONS);
    save.mockReset().mockResolvedValue(null);
    saveRegistration.mockReturnValue(save);
  });
  afterEach(() => cleanup());

  it("offers a targeted follow-up when a replay belongs to a previous launch", async () => {
    show(blocked());
    const region = await openPreparation();
    const id = "77777777-7777-4777-8777-777777777777";
    await act(async () => { dialog.mock.lastCall![0].onLaunched(id); });
    expect(await region.findByText(/ne figure pas dans le dernier lancement/)).toBeVisible();
    expect(region.getByRole("link", { name: "Voir le suivi et les actions" }))
      .toHaveAttribute("href", `/dashboard/affaires/${projectId}/takeoff?job=${id}`);
  });

  it.each([
    ["personal_api_key", "Reprendre avec ma clé API"],
    ["chatgpt_plan", "Reprendre avec mon forfait"],
  ] as const)("uses the current %s settings instead of the previous disconnect warning", async (source, button) => {
    payment.mockResolvedValue(fixtureTakeoffPaymentOptions(source));
    const data = blocked({ reason: "CHATGPT_NOT_CONNECTED", action: "resume", hasPayer: true, payerIsViewer: true });
    read.mockImplementation(async () => ({ ok: true, data }));
    show(data);
    expect(await screen.findByRole("button", { name: button })).toBeInTheDocument();
    expect(await screen.findByText(/Réglages IA disponibles/)).toBeInTheDocument();
    expect(screen.queryByText(/ChatGPT non connecté/)).toBeNull();
  });

  // A gesture answered by a request still held is no success: its title says it did not start, its reason under it.
  it("says a request taken on but still held did not start, never that it was taken on", async () => {
    const message = "La confirmation du dossier n’a engagé aucun forfait ChatGPT. Un métreur peut le prendre en charge.";
    assume.mockResolvedValue({ ok: true, data: { requestId, state: "blocked", reason: "MANDATE_REQUIRED", message, action: "none", actionLabel: null } });
    show(blocked());
    await userEvent.setup().click(screen.getByRole("button", { name: "Prendre en charge avec mon forfait" }));
    expect(toast.warning).toHaveBeenCalledWith({ title: "Métré non démarré", description: message, durationMs: 6000 });
    expect(toast.success).not.toHaveBeenCalled();
  });

  // Taken on is said only of a request that started (checked or admitted); a request replaced, or waiting for its
  // dossier, says it did not start or waits, as the activity's next step does.
  it.each([
    ["evaluating", null, "success", "Métré pris en charge avec votre forfait"],
    ["admitted", null, "success", "Métré pris en charge avec votre forfait"],
    ["blocked", "ANOTHER_ANALYSIS_RUNNING", "warning", "Métré en attente"],
    ["superseded", null, "warning", "Métré non démarré"],
    ["not_eligible", "DOSSIER_PROCESSING", "warning", "Métré non démarré"],
  ] as const)("titles a take-on answered « %s » by where the request stands", async (state, reason, kind, title) => {
    assume.mockResolvedValue({ ok: true, data: { requestId, state, reason, message: null, action: "none", actionLabel: null } });
    show(blocked());
    await userEvent.setup().click(screen.getByRole("button", { name: "Prendre en charge avec mon forfait" }));
    expect(toast[kind]).toHaveBeenCalledWith(expect.objectContaining({ title }));
    expect(toast[kind === "success" ? "warning" : "success"]).not.toHaveBeenCalled();
  });

  it("takes the request on with the revision and the action the zone showed, then reads the affaire again", async () => {
    assume.mockResolvedValue({ ok: true, data: { requestId, state: "evaluating", reason: null, message: null, action: "none", actionLabel: null } });
    const { onChanged } = show(blocked());
    expect(screen.getByRole("region", { name: "Métré de l’affaire" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Prendre en charge avec mon forfait" }));
    expect(assume).toHaveBeenCalledWith({ projectId, requestId, seenRevision: 4, action: "take_on" });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("saves the options and resumes the same request with the current key only after explicit confirmation", async () => {
    const data = blocked({ reason: "API_KEY_CONNECTION_CHANGED", action: "resume", hasPayer: true, payerIsViewer: true });
    read.mockResolvedValue({ ok: true, data });
    payment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
    save.mockRejectedValueOnce(new Error("Fictional save failure")).mockResolvedValueOnce(8);
    assume.mockResolvedValue({ ok: true, data: { requestId, state: "evaluating", reason: null, message: null, action: "none", actionLabel: null } });
    const { onChanged } = show(data);
    const user = userEvent.setup();
    const launch = await openPreparation(user);
    const resume = await launch.findByRole("button", { name: "Reprendre avec ma clé API" });
    expect(launch.getByRole("heading", { name: "Reprendre la demande existante" })).toBeVisible();
    expect(launch.getByText(/Si son périmètre est déjà fixé, la demande le garde/)).toBeVisible();
    expect(dialog).toHaveBeenLastCalledWith(expect.objectContaining({ launchMode: { kind: "save_only", reason:
      "La clé API OpenAI du payeur a été remplacée ou retirée. Reprenez avec votre propre connexion.",
      waiting: { label: "En attente", itemList: false, reason: null } } }));
    expect(save).not.toHaveBeenCalled();
    expect(assume).not.toHaveBeenCalled();
    await user.click(resume);
    expect(await launch.findByRole("alert")).toHaveTextContent("Impossible d’enregistrer les options du métré. Réessayez.");
    expect(assume).not.toHaveBeenCalled();
    await user.click(resume);
    expect(assume).toHaveBeenCalledExactlyOnceWith({ projectId, requestId, seenRevision: 4, action: "resume", paymentChoice: {
      source: "personal_api_key", useProfile: true, expectedConnectionId: FIXTURE_KEY_CONNECTION,
      model: "gpt-6.1-sol", effort: "medium", expectedMaxCostCents: 2500,
    } });
    expect(save.mock.invocationCallOrder[1]).toBeLessThan(assume.mock.invocationCallOrder[0]!);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("region", { name: "Métré de l’affaire" })).toBeVisible();
  });

  it("offers the waiting request's own resume with the key chosen since the plan was disconnected, and starts nothing by itself (#1577)", async () => {
    const data = blocked({ reason: "CHATGPT_NOT_CONNECTED", action: "resume", hasPayer: true, payerIsViewer: true });
    read.mockResolvedValue({ ok: true, data });
    payment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
    assume.mockResolvedValue({ ok: true, data: { requestId, state: "evaluating", reason: null, message: null, action: "none", actionLabel: null } });
    show(data);
    const user = userEvent.setup();
    const launch = await openPreparation(user);
    const resume = await launch.findByRole("button", { name: "Reprendre avec ma clé API" });
    expect(dialog).toHaveBeenLastCalledWith(expect.objectContaining({ launchMode: { kind: "save_only",
      reason: "La demande de métré est en attente : reprenez-la dans « Vérifier et lancer ».",
      waiting: { label: "En attente", itemList: false, reason: null } } }));
    expect(launch.queryByText(/avec votre forfait/)).toBeNull();
    expect(assume).not.toHaveBeenCalled();
    await user.click(resume);
    expect(assume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId, action: "resume",
      paymentChoice: expect.objectContaining({ source: "personal_api_key", expectedMaxCostCents: 2500 }) }));
  });

  // « Annuler ce lancement »: one confirmation, then the zone reads itself at once and its options launch again, with no
  // predecessor (the canceled launch never had an analysis).
  it("cancels a launch that waits from its options, after one confirmation, then launches again from them", async () => {
    const waiting = blocked({ reason: "ITEM_LIST_TO_PREPARE", action: "none", hasPayer: true, canStart: true, canCancel: true });
    const canceled = blocked({ state: "superseded", reason: "CANCELED_BY_MEMBER", action: "none", hasPayer: true, canStart: false,
      canCancel: false, canceledBy: "vous" });
    // The zone reads the launch waiting until the database canceled it.
    read.mockResolvedValue({ ok: true, data: waiting });
    cancel.mockImplementation(async () => {
      read.mockResolvedValue({ ok: true, data: canceled });
      return { ok: true, data: { outcome: "canceled", message: "Lancement annulé." } };
    });
    const { onChanged } = show(waiting);
    const user = userEvent.setup();
    await openPreparation(user);
    expect(dialog).toHaveBeenLastCalledWith(expect.objectContaining({ launchMode: expect.objectContaining({ kind: "save_only" }) }));
    await user.click(screen.getByRole("button", { name: "Annuler ce lancement" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Annuler ce lancement ?" });
    expect(within(confirm).getByText("Le métré ne démarrera pas. Vos options restent enregistrées : vous pourrez relancer.")).toBeVisible();
    expect(cancel).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Annuler ce lancement" }));
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ projectId, requestId });
    await waitFor(() => expect(dialog).toHaveBeenLastCalledWith(expect.objectContaining({
      launchMode: expect.objectContaining({ kind: "request", predecessorJobId: null }) })));
    expect(screen.queryByRole("button", { name: "Annuler ce lancement" })).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(expect.objectContaining({ title: "Lancement annulé" }));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("keeps the launch and says why when its cancel is refused", async () => {
    cancel.mockResolvedValue({ ok: false, error: { status: 409, code: "CONFLICT", retryable: false,
      message: "Le métré a déjà démarré : il ne peut plus être annulé. Suivez-le dans le centre d’activité." } });
    const waiting = blocked({ reason: "ITEM_LIST_TO_PREPARE", action: "none", hasPayer: true, canCancel: true });
    read.mockResolvedValue({ ok: true, data: waiting });
    const { onChanged } = show(waiting);
    const user = userEvent.setup();
    await openPreparation(user);
    await user.click(screen.getByRole("button", { name: "Annuler ce lancement" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Annuler ce lancement ?" });
    await user.click(within(confirm).getByRole("button", { name: "Annuler ce lancement" }));
    expect(await within(confirm).findByRole("alert")).toHaveTextContent("Le métré a déjà démarré : il ne peut plus être annulé.");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("offers no cancel to a member the database does not let cancel", async () => {
    show(blocked({ reason: "ITEM_LIST_TO_PREPARE", action: "none", hasPayer: true, canCancel: false }));
    await openPreparation();
    expect(screen.queryByRole("button", { name: "Annuler ce lancement" })).not.toBeInTheDocument();
  });

  it("keeps recovery from proceeding before the preparation has registered its save", async () => {
    const data = blocked({ reason: "API_KEY_CONNECTION_CHANGED", action: "resume", hasPayer: true, payerIsViewer: true });
    read.mockResolvedValue({ ok: true, data });
    payment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
    saveRegistration.mockReturnValue(null);
    show(data);
    const user = userEvent.setup();
    const launch = await openPreparation(user);
    await user.click(await launch.findByRole("button", { name: "Reprendre avec ma clé API" }));
    expect(await launch.findByRole("alert")).toHaveTextContent("Impossible d’enregistrer les options du métré. Réessayez.");
    expect(save).not.toHaveBeenCalled();
    expect(assume).not.toHaveBeenCalled();
  });

  it("says a refused gesture in the zone and keeps the state shown", async () => {
    assume.mockResolvedValue({ ok: false, error: { status: 409, code: "CONFLICT", retryable: false,
      message: "Le métré de cette affaire a changé depuis votre lecture. Actualisez avant de le prendre en charge." } });
    const { onChanged } = show(blocked());
    await userEvent.setup().click(screen.getByRole("button", { name: "Prendre en charge avec mon forfait" }));
    expect(await screen.findByText("Le métré de cette affaire a changé depuis votre lecture. Actualisez avant de le prendre en charge.")).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });

  // One browser, two members (the session changed without a reload): each reads the zone the server read for them, never
  // the one cached for the other, and an answer the server read for another member is never shown.
  it("never shows a member the zone read for another member in the same browser", async () => {
    const cache = new Map<string, unknown>();
    // The operator's page could not be read by the server: the zone reads it once shown, and caches it.
    showAs(OPERATOR, null, cache);
    expect(await screen.findByRole("button", { name: "Prendre en charge avec mon forfait" })).toBeInTheDocument();
    cleanup();
    const director = { ...blocked({ reason: "OPERATOR_REQUIRED", action: "none" }), canOperate: false, viewer: DIRECTOR };
    showAs(DIRECTOR, director, cache);
    expect(screen.getByText("Prise en charge par un métreur requise.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Prendre en charge|Options du métré/ })).not.toBeInTheDocument();
  });

  it("never shows an answer the server read for another member than the page's", async () => {
    // The other member's answer names a piece the request left out, which this member may not read.
    read.mockImplementation(async () => ({ ok: true, data: blocked({ coverage: { plansRetained: 1,
      plansOmitted: [{ name: "Plan confidentiel indice C.pdf", reason: "alternate" }], referencesOmitted: [] } }) }));
    showAs(DIRECTOR, null, new Map());
    expect(await screen.findByText("L’état du métré n’a pas pu être lu. Réessayez dans un instant.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Prendre en charge|Options du métré/ })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Plan confidentiel indice C");
    // Nothing of its coverage either: neither the count of plans retained nor an omitted plan's reason (« retenue »).
    expect(screen.queryByText("Plans retenus")).toBeNull();
    expect(document.body.textContent).not.toMatch(/retenu/i);
  });

  it("keeps preparation open after a failed save and leaves after a successful retry", async () => {
    save.mockRejectedValueOnce(new Error("Revision conflict"));
    const user = userEvent.setup();
    show(blocked());
    await openPreparation(user);
    await waitFor(() => expect(saveRegistration).toHaveReturnedWith(save));
    await user.click(screen.getByRole("button", { name: "Retour aux métrés" }));
    expect(await screen.findByText("L’enregistrement a échoué. Vos réponses restent affichées.")).toBeVisible();
    expect(screen.getByRole("region", { name: "Préparer le métré" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retour aux métrés" }));
    expect(await screen.findByRole("region", { name: "Métré de l’affaire" })).toBeVisible();
    expect(save).toHaveBeenCalledTimes(2);
  });

  // M653-02: what the reading of plans did not receive of the CCTP, said by piece and without any passage.
  it("says the CCTP left out for lack of text and counts the passages withheld and the pages unread of the others", () => {
    show(blocked({ coverage: { plansRetained: 1, plansOmitted: [],
      referencesOmitted: [{ name: "CCTP scanné.pdf", reason: "no_text" }],
      referencesWithheld: [{ name: "CCTP lot 9.pdf", passages: 3 }, { name: "CCTP lot 11.pdf", passages: 0, unreadPages: 4 }] } }));
    expect(screen.getByText("1 plan")).toBeInTheDocument();
    // Named in the zone, readable without a press (round 4 of the redesign's review: it hid behind « 1 pièce »).
    expect(within(screen.getByRole("list", { name: "Pièces non lues" })).getByText(/CCTP scanné\.pdf \(sans texte lisible/)).toBeVisible();
    // Each line names only the pieces it counts something of.
    expect(screen.getByText(/Passages chiffrés du CCTP non transmis au lecteur de plans, gardés pour la comparaison : CCTP lot 9\.pdf \(3\)\./)).toBeInTheDocument();
    expect(screen.getByText(/Pages du CCTP lues en partie, non transmises au lecteur de plans : CCTP lot 11\.pdf \(4\)\./)).toBeInTheDocument();
  });

  it("says on the one line of « Chiffrage » that passages of the CCTP were withheld, their piece under the fold", async () => {
    const data = blocked({ coverage: { plansRetained: 1, plansOmitted: [], referencesOmitted: [],
      referencesWithheld: [{ name: "CCTP lot 9.pdf", passages: 3 }] } });
    read.mockResolvedValue({ ok: true, data });
    show(data, true, vi.fn(), true);
    expect(screen.getByText(/passages chiffrés du CCTP non transmis$/)).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "Détails et actions du métré" }));
    expect(screen.getByText(/gardés pour la comparaison : CCTP lot 9\.pdf \(3\)\./)).toBeVisible();
  });

  // A reading of eleven plans: its state once (the badge), what to do once, one muted line of facts, one review in ink
  // and each plan's under one disclosure, by name.
  it("says an ended reading of several plans once, and offers each plan's review under one disclosure", async () => {
    const jobs = Array.from({ length: 11 }, (_, index) => ({ id: `job-${index + 1}`, name: index === 0 ? "Plan RDC.pdf" : null,
      status: "completed" as const, statusLabel: "Analyse terminée", failure: null, reviewHref: `/review/job-${index + 1}`,
      createdAt: "2026-12-07T20:00:00.000Z", finishedAt: `2026-12-07T22:${String(10 + index).padStart(2, "0")}:00.000Z` }));
    const data = { ...blocked({ state: "closed", reason: null, outcome: "success", action: "none", closedAt: "2026-12-07T22:53:00.000Z",
      units: { expected: 11, succeeded: 11, failed: 0, canceled: 0 }, jobs, completionEventId: "event-1",
      coverage: { plansRetained: 11, plansOmitted: [], referencesOmitted: [] } }),
    latestEnd: { eventId: "event-1", outcome: "success" as const, finishedAt: "2026-12-07T22:53:00.000Z", reason: null } };
    read.mockImplementation(async () => ({ ok: true, data }));
    show(data);
    const zone = screen.getByRole("region", { name: "Métré de l’affaire" });
    expect(zone.textContent?.match(/termin/gi)).toHaveLength(1);
    expect(within(zone).getByText("Vérifiez les quantités proposées avant de les envoyer au devis.")).toBeVisible();
    expect(within(zone).getByText(`11 plans · ${formatAffaireTakeoffZoneDate("2026-12-07T22:53:00.000Z")}`)).toBeVisible();
    expect(within(zone).getAllByRole("link", { name: /^Revoir/ }).map((link) => [link.textContent, link.getAttribute("href")]))
      .toEqual([["Revoir le dernier plan lu", "/review/job-11"]]);
    const disclosure = within(zone).getByRole("button", { name: "Revoir un plan 11" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await userEvent.setup().click(disclosure);
    const plans = within(zone).getByRole("list", { name: "Plans de l’analyse" });
    expect(within(plans).getAllByRole("link").map((link) => link.textContent)).toEqual(["Plan RDC.pdf",
      ...Array.from({ length: 10 }, (_, index) => `Plan ${index + 2}`)]);
    expect(within(plans).getByRole("link", { name: "Plan 5" })).toHaveAttribute("href", "/review/job-5");
  });

  // « Chiffrage »: the estimate comes first, so the zone is one line; what it does stays under its fold.
  it("condenses to one line that says a failure's cause once, and keeps every action under one fold", async () => {
    const cause = "Aucun résultat exploitable n’a été enregistré.";
    const job = { id: "job-1", name: "Plan RDC.pdf", status: "action_required" as const, statusLabel: "Échec", failure: cause,
      reviewHref: null, createdAt: "2026-12-07T20:00:00.000Z", finishedAt: "2026-12-07T22:10:00.000Z" };
    const data = { ...blocked({ state: "closed", reason: null, outcome: "failure", action: "none", closedAt: "2026-12-07T22:53:00.000Z",
      units: { expected: 1, succeeded: 0, failed: 1, canceled: 0 }, jobs: [job], completionEventId: "event-1" }),
    latestReview: { ...job, id: "job-0", status: "completed" as const, reviewHref: "/review/job-0" },
    dossierChangedSinceAnalysis: { added: [{ id: "piece-1", name: "Plan ajouté.pdf" }], replaced: [], removed: [] },
    latestEnd: { eventId: "event-1", outcome: "failure" as const, finishedAt: "2026-12-07T22:53:00.000Z", reason: cause } };
    read.mockImplementation(async () => ({ ok: true, data }));
    const user = userEvent.setup();
    const zone = (revealRequest: number) => <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
      <ZoneWithNavigation projectId={projectId} initialData={data} dossier="confirmed" planFileCount={1} canOperate
        currentVersion={null} availableVersions={[]} plansContext={null} onReviewBrief={vi.fn()} onOpenDocuments={vi.fn()}
        onAddDocuments={vi.fn()} onChanged={vi.fn()} condensed revealRequest={revealRequest}
        renderPlans={(inZone) => <p>{inZone?.saidCause?.includes(cause) ? "Plans, cause déjà dite" : "Plans seuls"}</p>} />
    </SWRConfig>;
    const { rerender } = render(zone(0));
    const region = screen.getByRole("region", { name: "Métré de l’affaire" });
    expect(within(region).getByText("Échoué")).toBeVisible();
    expect(within(region).getAllByText(new RegExp(cause))).toHaveLength(1);
    expect(within(region).getByText("Dossier modifié depuis l’analyse")).toBeVisible();
    expect(within(region).getByRole("link", { name: "Ouvrir le métré" })).toHaveAttribute("href", `/dashboard/affaires/${projectId}/takeoff`);
    expect(within(region).queryByRole("button", { name: "Options du métré" })).not.toBeInTheDocument();
    const fold = within(region).getByRole("button", { name: "Détails et actions du métré" });
    await user.click(fold);
    expect(within(region).getByRole("link", { name: "Revoir l’analyse précédente" })).toBeVisible();
    expect(within(region).getByRole("button", { name: "Options du métré" })).toBeVisible();
    expect(within(region).getByRole("link", { name: "Consultations fournisseurs" })).toBeVisible();
    expect(within(region).getByText("Ajoutés : Plan ajouté.pdf")).toBeVisible();
    expect(within(region).getByText("Plans, cause déjà dite")).toBeVisible();
    // A link to the zone opens a fold the member had closed.
    await user.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "false");
    rerender(zone(1));
    expect(fold).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the options in the mode the zone decided, and offers a reader neither gesture nor options", async () => {
    show(blocked());
    await openPreparation();
    expect(screen.getByRole("region", { name: "Préparer le métré" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(dialog).toHaveBeenLastCalledWith(expect.objectContaining({ open: true, asPage: true, launchMode: expect.objectContaining({ kind: "save_only" }) }));
    cleanup();
    // Launched and waiting for its list of items: the options say so, to lead the member to « Postes à mesurer ».
    const waiting = blocked({ reason: "ITEM_LIST_TO_PREPARE", action: "none" });
    read.mockResolvedValue({ ok: true, data: waiting });
    show(waiting);
    await openPreparation();
    expect(dialog).toHaveBeenLastCalledWith(expect.objectContaining({ launchMode: expect.objectContaining({ kind: "save_only",
      waiting: expect.objectContaining({ label: "En attente", itemList: true }) }) }));
    cleanup();
    show(blocked({ reason: "OPERATOR_REQUIRED", action: "none" }), false);
    expect(screen.getByText("Prise en charge par un métreur requise.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Prendre en charge|Options du métré/ })).not.toBeInTheDocument();
  });
});

// The zone is read again when the affaire's takeoff marker moved, never on a timer of its own: one check per browser
// every 8 s while a plan is read, none while nothing runs, none in a hidden tab (takeoff-activity-feed.ts).
describe("AffaireTakeoffZone follows the affaire's takeoff", () => {
  const marker = { value: "m1" as string | null, pace: "reading" as "reading" | "watching" | "waiting" | null, status: 200 };
  const checks: number[] = [];
  const running = () => ({ ...blocked({ state: "admitted", reason: null, action: "none", canStart: false, admittedAt: "2026-11-21T08:01:00.000Z",
    units: { expected: 2, succeeded: 0, failed: 0, canceled: 0 } }), activityMarker: marker.value });
  const ended = () => ({ ...blocked({ state: "closed", reason: null, action: "none", canStart: false, admittedAt: "2026-11-21T08:01:00.000Z",
    closedAt: "2026-11-21T08:20:00.000Z", outcome: "success", units: { expected: 2, succeeded: 2, failed: 0, canceled: 0 } }),
  activityMarker: marker.value });
  let visibility: ReturnType<typeof vi.spyOn> | null = null;
  const setVisibility = (state: DocumentVisibilityState) => {
    visibility?.mockRestore();
    visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-21T08:10:00.000Z"));
    Object.assign(marker, { value: "m1", pace: "reading", status: 200 });
    checks.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      expect(url).toBe(`/api/takeoff/activity-center/marker?project_id=${projectId}`);
      checks.push(Date.now());
      if (marker.status !== 200) return new Response(JSON.stringify({ ok: false }), { status: marker.status });
      return new Response(JSON.stringify({ ok: true, data: { marker: marker.value, pace: marker.pace, viewer: OPERATOR } }));
    }));
  });
  afterEach(() => {
    visibility?.mockRestore();
    visibility = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("follows the plan stages and a blocked plan as the marker changes", async () => {
    const data = (label: string) => {
      const current = running();
      const task = { name: "Étage", status: "processing" as const, statusLabel: "En cours", failure: null,
        reviewHref: null, createdAt: "2026-11-21T08:01:00.000Z", finishedAt: null };
      current.request!.jobs = [
        { ...task, id: "a", reading: { name: "Étage", state: "running", label } },
        { ...task, id: "b", name: "Toiture", status: "action_required", reading: {
          name: "Toiture", state: "failed", label: "Lecture non démarrée", reason: "Poste indisponible." } },
      ];
      return current;
    };
    showAs(OPERATOR, data("Identification et mesure IA"), new Map());
    await advance(100);
    const list = within(screen.getByRole("list", { name: "Avancement par plan" }));
    expect(list.getByText("Étage")).toBeVisible();
    expect(list.getByText("Identification et mesure IA")).toBeVisible();
    expect(list.getByText("Toiture")).toBeVisible();
    expect(list.getByText("Poste indisponible.")).toBeVisible();
    marker.value = "m2";
    read.mockImplementation(async () => ({ ok: true, data: data("Contrôle indépendant") }));
    await advance(8_000);
    expect(list.getByText("Contrôle indépendant")).toBeVisible();
    expect(list.queryByText("Identification et mesure IA")).toBeNull();
  });

  it("reads nothing more while nothing runs", async () => {
    marker.pace = null;
    showAs(OPERATOR, ended(), new Map());
    await advance(30 * 60_000);
    expect(checks).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
  });

  // The minute after a launch is the one members watch: the zone re-read itself every 15 s while its request was
  // evaluated, and showed the admission within 15 s plus its read. The marker server answers the pace of what the
  // database holds (takeoffActivityPace), and the zone shows the admission as soon.
  it("shows an admission written 3 s after a launch within 15 s plus the read", async () => {
    const launched = Date.now();
    let admittedAt: string | null = null;
    const serverPace = () => {
      const shown = { id: requestId, state: admittedAt ? "admitted" : "evaluating", reason_code: null, admitted_at: admittedAt, updated_at: admittedAt };
      return takeoffActivityPace({ open: [shown], shown, unrequestedRunning: false, now: Date.now(), moving: admittedAt
        ? [{ status: "pending", launch_request_id: requestId, processing_strategy: "sync", provider_batch_state: null, created_at: admittedAt }] : [] });
    };
    marker.pace = serverPace();
    const evaluating = { ...blocked({ state: "evaluating", reason: null, action: "none", canStart: true }), activityMarker: marker.value };
    showAs(OPERATOR, evaluating, new Map());
    await advance(100);
    const before = screen.getByText("Métré de l’affaire").parentElement!.textContent;
    // The launch from this page: its gesture wakes the check.
    await act(async () => { wakeAnalysisProgress(); await vi.advanceTimersByTimeAsync(100); });

    await advance(launched + 3_000 - Date.now());
    admittedAt = new Date().toISOString();
    marker.value = "m2";
    marker.pace = serverPace();
    read.mockImplementation(async () => ({ ok: true, data: running() }));
    await advance(15_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Métré de l’affaire").parentElement!.textContent).not.toBe(before);
  });

  // The app's SWR configuration dedupes reads within 4 s: a read the marker asks for 1 s after another is still sent.
  it("reads the zone again 1 s after a read when a gesture finds the marker moved again", async () => {
    showAs(OPERATOR, running(), new Map());
    await advance(100);
    marker.value = "m2";
    read.mockImplementation(async () => ({ ok: true, data: running() }));
    await advance(8_000);
    expect(read).toHaveBeenCalledTimes(1);
    marker.value = "m3";
    marker.pace = null;
    read.mockImplementation(async () => ({ ok: true, data: ended() }));
    await act(async () => { wakeAnalysisProgress(); await vi.advanceTimersByTimeAsync(1_000); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Métré de l’affaire").parentElement!.textContent).toContain("Terminé");
  });

  // The affaire's hub keeps the zone mounted in a section that is not on view: it reads nothing there, and reads once
  // when its section is shown if the marker moved meanwhile (on main a hidden zone was read on focus only, unless live).
  it("reads nothing while it is not on view, and once when shown if the marker moved", async () => {
    const { setOnView } = showAs(OPERATOR, running(), new Map(), false);
    await advance(1_000);
    read.mockImplementation(async () => ({ ok: true, data: ended() }));
    marker.value = "m2";
    await advance(60_000);
    expect(read).not.toHaveBeenCalled();
    setOnView(true);
    await advance(100);
    expect(read).toHaveBeenCalledTimes(1);
    await advance(60_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads nothing on a return to the tab while it is not on view", async () => {
    marker.pace = null;
    showAs(OPERATOR, ended(), new Map(), false);
    await advance(6 * 60_000);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await advance(1_000);
    expect(read).not.toHaveBeenCalled();
  });

  it("checks the marker every 8 s while a plan is read, and shows its end within 10 s", async () => {
    showAs(OPERATOR, running(), new Map());
    await advance(60_000);
    expect(checks).toHaveLength(8);
    expect(read).not.toHaveBeenCalled();
    const before = screen.getByText("Métré de l’affaire").parentElement!.textContent;

    marker.value = "m2";
    marker.pace = null;
    read.mockImplementation(async () => ({ ok: true, data: ended() }));
    await advance(10_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ projectId });
    expect(screen.getByText("Métré de l’affaire").parentElement!.textContent).not.toBe(before);
    await advance(30 * 60_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(checks).toHaveLength(9);
  });

  it("reads nothing in a hidden tab, then checks once and reads the zone once when it is shown", async () => {
    showAs(OPERATOR, running(), new Map());
    await advance(1_000);
    setVisibility("hidden");
    const checked = checks.length;
    marker.value = "m2";
    read.mockImplementation(async () => ({ ok: true, data: ended() }));
    await advance(10 * 60_000);
    expect(checks).toHaveLength(checked);
    expect(read).not.toHaveBeenCalled();
    setVisibility("visible");
    await advance(1_000);
    expect(checks).toHaveLength(checked + 1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("never reads the zone twice at once, nor in a tab hidden while it read", async () => {
    showAs(OPERATOR, running(), new Map());
    await advance(1_000);
    // A slow read: the marker moves again while it is read.
    const settle: Array<() => void> = [];
    let inFlight = 0, maxInFlight = 0;
    read.mockImplementation(() => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const answer = running();
      return new Promise((resolve) => settle.push(() => { inFlight--; resolve({ ok: true, data: answer }); }));
    });
    marker.value = "m2";
    await advance(8_000);
    expect(read).toHaveBeenCalledTimes(1);
    marker.value = "m3";
    await advance(16_000);
    expect(read).toHaveBeenCalledTimes(1);
    // Hidden before its read answers (with the marker m2): nothing more is read while hidden.
    setVisibility("hidden");
    await act(async () => { settle.shift()!(); await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(read).toHaveBeenCalledTimes(1);
    // Shown again: one check, which finds m3, and one read.
    setVisibility("visible");
    await advance(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(1);
  });

  // While its read fails, the zone reads once for each real move of the marker (a failure joins the retry chain), never
  // at each check of the same marker; the chain tries again 30 s after the first failure, then 60 s, then 110 s.
  it("tries a failed read again 30 s later, once per move of the marker meanwhile, keeping the state shown", async () => {
    showAs(OPERATOR, running(), new Map());
    await advance(1_000);
    read.mockImplementation(async () => { throw new Error("réseau"); });
    marker.value = "m2";
    await advance(8_000);
    expect(read).toHaveBeenCalledTimes(1);
    // A real move at 9 s: read once at the next check (16 s), then nothing at the checks of the same marker.
    marker.value = "m3";
    await advance(16_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Métré de l’affaire")).toBeTruthy();
    // The chain began with the failure at 8 s: it tries again at 38 s; two failures since, so the next step is 110 s.
    await advance(12_000);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(2_000);
    expect(read).toHaveBeenCalledTimes(3);
    read.mockImplementation(async () => ({ ok: true, data: ended() }));
    await advance(108_000);
    expect(read).toHaveBeenCalledTimes(3);
    await advance(2_000);
    expect(read).toHaveBeenCalledTimes(4);
  });

  // A check that failed, could not vouch for the affaire or was refused says nothing changed no more than it says
  // something did: the zone reads itself, which reports its own failure or refusal.
  it.each([
    ["failed", () => { marker.status = 503; }],
    ["was refused", () => { marker.status = 401; }],
  ])("reads the zone after a check that %s", async (_label, change) => {
    showAs(OPERATOR, running(), new Map());
    await advance(1_000);
    expect(read).not.toHaveBeenCalled();
    change();
    await advance(8_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  // Beyond what the marker can vouch for, its answer and the zone's are both null: each check counts as a change. While a
  // plan is read, each one is read (every 8 s, the 10 s promise).
  it("reads the zone at each check that could not vouch for the affaire while a plan is read", async () => {
    marker.value = null;
    read.mockImplementation(async () => ({ ok: true, data: running() }));
    showAs(OPERATOR, running(), new Map());
    await advance(1_000);
    expect(read).toHaveBeenCalledTimes(1);
    await advance(8_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  // Server load (2026-12-09): checks also come with each return to the window. Beyond a plan read, the unvouched ones are
  // read at most once per the pace's cadence, the last one when it ends.
  it("reads the zone at most once per 15 s for unvouched checks while the zone's result is awaited", async () => {
    Object.assign(marker, { value: null, pace: "watching" });
    read.mockImplementation(async () => ({ ok: true, data: running() }));
    showAs(OPERATOR, running(), new Map());
    await advance(5_000);
    const before = checks.length;
    window.dispatchEvent(new Event("focus"));
    await advance(1_000);
    expect(checks.length).toBe(before + 1);
    expect(read).not.toHaveBeenCalled();
    await advance(8_000);
    expect(read).not.toHaveBeenCalled();
    await advance(2_000);
    expect(read).toHaveBeenCalledTimes(1);
    // The check at 20 s comes 5 s after that read: it is read at 30 s.
    await advance(13_000);
    expect(read).toHaveBeenCalledTimes(1);
    await advance(2_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads at once a marker that vouches again, without the read put off for an unvouched one", async () => {
    Object.assign(marker, { value: null, pace: "waiting" });
    read.mockImplementation(async () => ({ ok: true, data: running() }));
    showAs(OPERATOR, running(), new Map());
    await advance(9_000);
    expect(read).not.toHaveBeenCalled();
    marker.value = "m2";
    window.dispatchEvent(new Event("focus"));
    await advance(1_000);
    expect(read).toHaveBeenCalledTimes(1);
    await advance(25_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("stays on the run if the options cannot refresh, then opens on retry", async () => {
    showAs(OPERATOR, { ...running(), dossierChangedSinceAnalysis: {
      added: [{ id: "n02", name: "N02.pdf" }], removed: [], replaced: [],
    } }, new Map());
    await advance(1_000);
    read.mockRejectedValueOnce(new Error("réseau")).mockResolvedValueOnce({ ok: true, data: ended() });
    const open = () => screen.getByRole("button", { name: "Options du métré" }).click();
    await act(async () => { open(); });
    expect(toast.error).toHaveBeenCalledWith({ title: "État du métré indisponible. Réessayez." });
    expect(screen.queryByRole("region", { name: "Préparer le métré" })).toBeNull();
    await act(async () => { open(); await vi.dynamicImportSettled(); });
    expect(screen.getByRole("region", { name: "Préparer le métré" })).toBeVisible();
  });

  it("says why the options stay closed when the member may no longer operate the takeoff", async () => {
    showAs(OPERATOR, running(), new Map());
    await advance(1_000);
    read.mockResolvedValue({ ok: true, data: { ...ended(), canOperate: false } });
    await act(async () => { screen.getByRole("button", { name: "Options du métré" }).click(); });
    expect(toast.error).toHaveBeenCalledWith({ title: "Préparation indisponible. Actualisez l’affaire." });
    expect(screen.queryByRole("region", { name: "Préparer le métré" })).toBeNull();
  });

  it.each([
    ["checking the plans", () => blocked({ state: "evaluating", reason: null, action: "none", hasPayer: true })],
    ["waiting for another run", () => blocked({ reason: "ANOTHER_ANALYSIS_RUNNING", action: "none", hasPayer: true })],
    ["reading a plan", running],
  ] as const)("opens the retry selection if the cached run was still %s when it finished", async (_label, cached) => {
    showAs(OPERATOR, { ...cached(), activityMarker: marker.value }, new Map());
    await advance(1_000);
    const closed = ended();
    const id = "77777777-7777-4777-8777-777777777777";
    read.mockResolvedValue({ ok: true, data: { ...closed, planDispatch: true,
      request: { ...closed.request, outcome: "failure", jobs: [{ id, status: "failed" }] } } });
    await act(async () => { screen.getByRole("button", { name: "Options du métré" }).click(); });
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(dialog.mock.lastCall![0].launchMode).toMatchObject({ kind: "request", predecessorJobId: id });
  });

  // CI, RELANCE04 and RELANCE06: a new answer would replace the plans the member is choosing from in the options; the
  // zone keeps the answer they opened them on, and reads itself once they close them.
  it("keeps the answer the options were opened on, and reads itself when they close", async () => {
    showAs(OPERATOR, running(), new Map());
    await advance(1_000);
    read.mockResolvedValueOnce({ ok: true, data: running() });
    act(() => screen.getByRole("button", { name: "Options du métré" }).click());
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(read).toHaveBeenCalledTimes(1);
    read.mockClear();
    expect(screen.getByRole("region", { name: "Vérifier et lancer" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Préparer le métré" })).toBeInTheDocument();
    marker.value = "m2";
    read.mockImplementation(async () => ({ ok: true, data: ended() }));
    await advance(30_000);
    expect(read).not.toHaveBeenCalled();
    const { onOpenChange } = dialog.mock.calls.at(-1)![0] as { onOpenChange: (open: boolean) => void };
    act(() => onOpenChange(false));
    await advance(1_000);
    expect(read).toHaveBeenCalledTimes(1);
    // Followed again: the next move reads it.
    marker.value = "m3";
    await advance(8_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads the zone again on a return to the tab after 5 minutes, whatever the marker", async () => {
    marker.pace = null;
    showAs(OPERATOR, ended(), new Map());
    await advance(4 * 60_000);
    window.dispatchEvent(new Event("focus"));
    await advance(1_000);
    expect(read).not.toHaveBeenCalled();
    await advance(60_000);
    window.dispatchEvent(new Event("focus"));
    await advance(1_000);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

