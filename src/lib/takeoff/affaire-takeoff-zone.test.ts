import { describe, expect, it } from "vitest";

import {
  buildAffaireTakeoffZone,
  formatAffaireTakeoffZoneDate,
  type AffaireTakeoffZoneData,
  type AffaireTakeoffZoneInput,
  type AffaireTakeoffZoneJob,
  type AffaireTakeoffZoneRequest,
} from "@/lib/takeoff/affaire-takeoff-zone";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import { describeTakeoffLaunchReason } from "@/lib/takeoff/launch-request";

const projectId = "11111111-1111-4111-8111-111111111111";
const reviewOf = (jobId: string) => `/dashboard/affaires/${projectId}/takeoff/${jobId}/review`;

function job(overrides: Partial<AffaireTakeoffZoneJob> = {}): AffaireTakeoffZoneJob {
  return {
    id: "22222222-2222-4222-8222-222222222222", name: "Plans RDC.pdf", status: "completed", statusLabel: "Analyse terminée",
    failure: null, reviewHref: reviewOf("22222222-2222-4222-8222-222222222222"),
    createdAt: "2026-11-21T08:00:00.000Z", finishedAt: "2026-11-21T08:20:00.000Z", ...overrides,
  };
}

function request(overrides: Partial<AffaireTakeoffZoneRequest> = {}): AffaireTakeoffZoneRequest {
  return {
    id: "33333333-3333-4333-8333-333333333333", origin: "automatic", state: "blocked", mandateRevision: 2,
    reason: "MANDATE_REQUIRED", pieces: [], hasPayer: false, payerIsViewer: false,
    createdAt: "2026-11-21T08:00:00.000Z", admittedAt: null, closedAt: null, outcome: null,
    units: { expected: null, succeeded: 0, failed: 0, canceled: 0 }, action: "none", canStart: true, jobs: [], coverage: null,
    completionEventId: null, ...overrides,
  };
}

function data(overrides: Partial<AffaireTakeoffZoneData> = {}): AffaireTakeoffZoneData {
  return { active: true, canOperate: true, confirmedWithoutRequest: false, request: null, dossierChangedSinceAnalysis: null,
    latestJob: null, latestReview: null, latestEnd: null, unrequestedRunning: false,
    viewer: { tenantId: "44444444-4444-4444-8444-444444444444", userId: "55555555-5555-4555-8555-555555555555" }, ...overrides };
}

function zone(overrides: Partial<AffaireTakeoffZoneInput> = {}) {
  return buildAffaireTakeoffZone({ projectId, data: data(), dossier: "confirmed", planFileCount: 1, canOperate: true, ...overrides });
}

describe("buildAffaireTakeoffZone", () => {
  it("points to an unsynced plan in the dossier without requesting another upload", () => {
    const model = zone({ data: data({ active: false }), dossier: "brief_to_confirm", planFileCount: 0, receivedPlanCount: 1 });
    expect(model?.status).toBe("Plans au dossier");
    expect(model?.links).toContainEqual(expect.objectContaining({ kind: "documents" }));
    expect(model?.links.some(link => link.key === "plans")).toBe(false);
    expect(model?.options).toBeNull();
  });

  it("shows nothing for an affaire without plans, dossier, request or analysis", () => {
    expect(zone({ data: data({ active: false }), dossier: "empty", planFileCount: 0 })).toBeNull();
  });

  it("says when the takeoff cannot be read, without offering anything", () => {
    expect(zone({ data: null })).toMatchObject({
      status: "Indisponible", message: "L’état du métré n’a pas pu être lu. Réessayez dans un instant.", options: null, gesture: null,
    });
  });

  describe("before the automatic start is active", () => {
    it("offers an operator the options and today's launch on a version, and a reader only the state", () => {
      const operator = zone({ data: data({ active: false }), dossier: "brief_to_confirm" });
      expect(operator).toMatchObject({ status: "Non démarré", options: { mode: "version" }, gesture: null, live: false,
        message: "Aucune analyse des plans pour le moment. Lancez-la depuis les options du métré." });
      // Before the activation nothing starts at the dossier's confirmation: the zone never says it will.
      expect(operator!.message).not.toMatch(/démarrera/);
      expect(zone({ data: data({ active: false }), canOperate: false })).toMatchObject({
        options: null, message: "Aucune analyse des plans pour le moment." });
    });

    it("offers nothing to a member the takeoff's write rule refuses, even outside a director's review", () => {
      const model = zone({ data: data({ active: false, canOperate: false }) });
      expect(model).toMatchObject({ options: null, gesture: null, message: "Aucune analyse des plans pour le moment." });
      expect(zone({ data: data({ canOperate: false, request: request({ action: "take_on" }) }) })).toMatchObject({ gesture: null, options: null });
    });

    it("never offers a take-over a request could still show once the activation was withdrawn", () => {
      const model = zone({ data: data({ active: false, request: request({ action: "take_on" }) }) });
      expect(model).toMatchObject({ gesture: null, options: { mode: "version" } });
    });
  });

  describe("once the automatic start is active", () => {
    it("waits for the dossier: its piece or its brief, options saved but no competing launch", () => {
      const model = zone({ dossier: "brief_to_confirm" });
      expect(model).toMatchObject({ status: "En attente du dossier", message: describeTakeoffLaunchReason("BRIEF_NOT_CONFIRMED"),
        links: [expect.objectContaining({ kind: "brief", label: "Revoir le brief" })] });
      expect(model!.options).toMatchObject({ mode: "save_only" });
    });

    it("offers a first analysis on an affaire whose plans have no dossier, and after a dossier confirmed before the activation", () => {
      expect(zone({ dossier: "empty" })).toMatchObject({ options: { mode: "request", predecessorJobId: null } });
      expect(zone({ data: data({ confirmedWithoutRequest: true }) })).toMatchObject({
        status: "Métré non demandé", message: "Choisissez les plans à analyser dans les options du métré.",
        options: { mode: "request", predecessorJobId: null } });
    });

    it("gives the member who may pay the gesture the request allows, and only the state to a director", () => {
      const takeOn = zone({ data: data({ request: request({ action: "take_on" }) }) });
      expect(takeOn).toMatchObject({ status: "Non démarré", message: describeTakeoffLaunchReason("MANDATE_REQUIRED"),
        gesture: { kind: "take_on", label: "Prendre en charge avec mon forfait", requestId: request().id, revision: 2 },
        options: { mode: "save_only" } });
      const director = zone({ canOperate: false, data: data({ request: request({ reason: "OPERATOR_REQUIRED" }) }) });
      expect(director).toMatchObject({ message: "Prise en charge par un métreur requise.",
        gesture: null, options: null });
    });

    it("sends the payer to Mon profil and to the connected Mac when the gesture needs them", () => {
      const resume = zone({ data: data({ request: request({ reason: "CHATGPT_NOT_CONNECTED", hasPayer: true, payerIsViewer: true,
        action: "resume" }) }) });
      expect(resume).toMatchObject({ gesture: { kind: "resume", label: "Reprendre avec mon forfait" }, awayFromMac: false });
      expect(resume!.links).toContainEqual({ key: "profile", kind: "href", label: "Connecter mon forfait", href: "/dashboard/profile#section-abonnement-chatgpt" });
      const away = zone({ data: data({ request: request({ reason: "CHATGPT_NOT_CONNECTED", action: "open_mac" }) }) });
      expect(away).toMatchObject({ gesture: null, awayFromMac: true });
    });

    it("names the pieces of a dossier blocking and leads to them", () => {
      const pieces = [{ id: "44444444-4444-4444-8444-444444444444", name: "Plan R+1.pdf" }];
      const model = zone({ data: data({ request: request({ reason: "PLAN_COPY_MISSING", pieces }) }) });
      expect(model).toMatchObject({ pieces, message: describeTakeoffLaunchReason("PLAN_COPY_MISSING", pieces) });
      expect(model!.links).toContainEqual(expect.objectContaining({ kind: "documents", label: "Voir le dossier" }));
    });

    // Lot 4: a reading against the list of items past its bounds says the plans to restrict and the effective limits.
    it("says the effective limits of a reading against the list that passes its bounds", () => {
      const pieces = [{ id: "44444444-4444-4444-8444-444444444444", name: "Plan R+1.pdf" }];
      const readingBounds = { ok: false, items: 1_700, plans: 1, readingCalls: 43, classifierCalls: 0, minutes: 65, maxRequestCalls: 480,
        maxPlanCalls: 40, maxPlanPages: 154 };
      const model = zone({ data: data({ request: request({ reason: "PLAN_SET_TOO_LARGE", pieces, readingBounds }) }) });
      expect(model?.message).toBe(describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", pieces, readingBounds));
      expect(model?.message).toContain("43 appels de lecture, environ 1 h 05 sur un Mac");
    });

    it("tells a reservation from an analysis its Mac took, and follows both", () => {
      const evaluating = zone({ data: data({ request: request({ state: "evaluating", reason: null, hasPayer: true }) }) });
      expect(evaluating).toMatchObject({ status: "En préparation", live: true, options: { mode: "save_only" } });
      expect(evaluating!.facts).toContain(`Demande enregistrée le ${formatAffaireTakeoffZoneDate("2026-11-21T08:00:00.000Z")}`);
      const admitted = (status: AffaireTakeoffZoneJob["status"]) => zone({ data: data({ request: request({ state: "admitted",
        reason: null, hasPayer: true, admittedAt: "2026-11-21T08:05:00.000Z", units: { expected: 1, succeeded: 0, failed: 0, canceled: 0 },
        jobs: [job({ status, reviewHref: null, finishedAt: null })] }) }) });
      expect(admitted("queued")).toMatchObject({ status: "En attente du Mac", live: true });
      expect(admitted("processing")).toMatchObject({ status: "En cours", live: true, reviews: [] });
      expect(admitted("processing")!.options).toMatchObject({ mode: "save_only" });
    });

    it("opens the review of a plan read while another one is still read (lot 3)", () => {
      const read = job();
      const reading = job({ id: "55555555-5555-4555-8555-555555555555", name: "Plans R+1.pdf", status: "processing", reviewHref: null });
      const model = zone({ data: data({ request: request({ state: "admitted", reason: null, hasPayer: true,
        units: { expected: 2, succeeded: 1, failed: 0, canceled: 0 }, jobs: [read, reading] }) }) });
      expect(model).toMatchObject({ status: "En cours", live: true,
        reviews: [{ key: read.id, name: { kind: "plan", name: "Plans RDC.pdf", rank: 1 }, href: read.reviewHref }] });
      expect(model!.facts).toContain("1 plan lu sur 2");
    });

    // The badge says the state, one sentence what to do, one fact the date: never « terminé » again in a notice.
    it("ends with the review, what to do and its date once, and a relaunch naming that analysis", () => {
      const done = job();
      const ended = (eventId: string) => zone({ data: data({
        request: request({ state: "closed", reason: null, outcome: "success", closedAt: "2026-11-21T08:20:00.000Z",
          units: { expected: 1, succeeded: 1, failed: 0, canceled: 0 }, jobs: [done], completionEventId: "event-1" }),
        latestReview: done,
        latestEnd: { eventId, outcome: "success", finishedAt: "2026-11-21T08:20:00.000Z", reason: null },
      }) });
      const model = ended("event-1");
      expect(model).toMatchObject({ status: "Terminé", tone: "success", live: false,
        message: "Vérifiez les quantités proposées avant de les envoyer au devis.",
        facts: [formatAffaireTakeoffZoneDate("2026-11-21T08:20:00.000Z")],
        reviews: [{ key: done.id, name: { kind: "analysis" }, href: done.reviewHref }], planReviews: [], notice: null,
        options: { mode: "request", predecessorJobId: done.id } });
      // The end of another analysis than the request's is still told.
      expect(ended("event-2")!.notice).toEqual({ eventId: "event-2", title: "Analyse terminée",
        at: formatTakeoffCompletionDate("2026-11-21T08:20:00.000Z"), reason: null });
      expect(model!.links).toContainEqual({ key: "activity", kind: "href", label: "Ouvrir le métré", href: `/dashboard/affaires/${projectId}/takeoff` });
    });

    // Eleven plans read, eleven reviews: one in ink (the latest plan read), each plan's under one disclosure, by name.
    it("offers one review in ink and each plan's by its name for a reading of several plans, never identical labels", () => {
      const plans = [1, 2, 3].map((index) => job({ id: `job-${index}`, name: index === 2 ? "Plan R+1.pdf" : null, reviewHref: reviewOf(`job-${index}`),
        finishedAt: `2026-11-21T08:2${index === 3 ? 0 : index + 1}:00.000Z` }));
      const model = zone({ data: data({ request: request({ state: "closed", reason: null, outcome: "success",
        closedAt: "2026-11-21T08:30:00.000Z", units: { expected: 3, succeeded: 3, failed: 0, canceled: 0 }, jobs: plans }) }) });
      expect(model!.reviews).toEqual([{ key: "job-2", name: { kind: "latest-plan" }, href: reviewOf("job-2") }]);
      expect(model!.planReviews).toEqual([
        { key: "job-1", name: null, rank: 1, href: reviewOf("job-1") },
        { key: "job-2", name: "Plan R+1.pdf", rank: 2, href: reviewOf("job-2") },
        { key: "job-3", name: null, rank: 3, href: reviewOf("job-3") },
      ]);
    });

    it("never hides an earlier review behind a later failure", () => {
      const earlier = job();
      const failed = job({ id: "66666666-6666-4666-8666-666666666666", status: "action_required", statusLabel: "Échec à corriger",
        failure: "Délai dépassé.", reviewHref: null });
      const model = zone({ data: data({
        request: request({ origin: "manual", state: "closed", reason: null, outcome: "failure", closedAt: "2026-11-21T09:00:00.000Z",
          units: { expected: 1, succeeded: 0, failed: 1, canceled: 0 }, jobs: [failed] }),
        latestJob: failed, latestReview: earlier,
      }) });
      expect(model).toMatchObject({ status: "Échoué", tone: "danger", message: "L’analyse s’est arrêtée : Délai dépassé.",
        reviews: [{ key: earlier.id, name: { kind: "previous" }, href: earlier.reviewHref }],
        options: { mode: "request", predecessorJobId: failed.id } });
    });

    it("shows what changed in the dossier since the analysis, with the options", () => {
      const change = { added: [{ id: "a", name: "Plan R+2.pdf" }], replaced: [], removed: [] };
      const model = zone({ data: data({ dossierChangedSinceAnalysis: change,
        request: request({ state: "closed", reason: null, outcome: "success", jobs: [job()] }) }) });
      expect(model).toMatchObject({ dossierChange: change, options: { mode: "request" } });
    });

    it("shows a start set aside by a relaunch, and a request stopped by its budget", () => {
      expect(zone({ data: data({ request: request({ state: "superseded", reason: null }) }) })).toMatchObject({
        status: "Remplacé", message: describeTakeoffLaunchReason("SUPERSEDED") });
      expect(zone({ data: data({ request: request({ state: "closed", reason: "BUDGET_EXHAUSTED", outcome: "failure", jobs: [] }) }) }))
        .toMatchObject({ status: "Échoué", message: describeTakeoffLaunchReason("BUDGET_EXHAUSTED") });
    });
  });

  describe("without any request", () => {
    it("shows an unreadable running job without disclosing its name or counts to the director", () => {
      expect(zone({ data: data({ confirmedWithoutRequest: true, unrequestedRunning: true, canOperate: false }),
        canOperate: false, planFileCount: 0 })).toMatchObject({
        tone: "progress", status: "En cours", live: true, message: "Une analyse de l’affaire est en cours.",
        facts: [], pieces: [], reviews: [], gesture: null, options: null,
      });
    });

    it("shows the affaire's latest analysis, whatever its version", () => {
      expect(zone({ data: data({ active: false, latestJob: job({ status: "processing", reviewHref: null, finishedAt: null }) }) }))
        .toMatchObject({ status: "En cours", live: true });
      const failed = job({ status: "action_required", failure: "Le PDF est invalide ou protégé.", reviewHref: null });
      expect(zone({ data: data({ active: false, latestJob: failed }) })).toMatchObject({
        status: "Échoué", message: "L’analyse s’est arrêtée : Le PDF est invalide ou protégé.", options: { mode: "version" } });
      expect(zone({ data: data({ latestJob: failed }) })).toMatchObject({ options: { mode: "request", predecessorJobId: failed.id } });
    });

    // An automatic start that cannot begin without a new dossier change, or without a payer who may pay, waits for nothing a
    // gesture or its Mac can do: the options launch, and the database sets that start aside.
    it("launches from the options when the automatic start cannot begin, and only saves while it can", () => {
      const waiting = request({ state: "not_eligible", reason: "NO_EXPLOITABLE_PLAN", canStart: false });
      expect(zone({ data: data({ request: waiting }) })).toMatchObject({ options: { mode: "request", predecessorJobId: null } });
      expect(zone({ data: data({ request: waiting, latestJob: job() }) }))
        .toMatchObject({ options: { mode: "request", predecessorJobId: job().id } });
      expect(zone({ data: data({ request: { ...waiting, canStart: true } }) })).toMatchObject({ options: { mode: "save_only" } });
    });

    // An analysis launched before the activation, outside any request, that has not ended (waiting, read, or failed with a
    // retry due): the database answers a launch with it, so the options only save while it runs, and the zone follows it.
    it("only saves the options while an analysis launched outside any request runs", () => {
      const legacy = job({ status: "processing", reviewHref: null, finishedAt: null });
      expect(zone({ data: data({ latestJob: legacy, unrequestedRunning: true }) })).toMatchObject({
        status: "En cours", live: true,
        options: { mode: "save_only", reason: "Une analyse de l’affaire est en cours : vos options s’appliqueront à la prochaine analyse." } });
      const closed = request({ state: "closed", reason: null, admittedAt: "2026-11-21T08:05:00.000Z", closedAt: "2026-11-21T08:30:00.000Z",
        outcome: "success", jobs: [job()] });
      expect(zone({ data: data({ request: closed, latestJob: legacy, unrequestedRunning: true }) })).toMatchObject({
        live: true, options: { mode: "save_only" } });
      // Once it ended, a relaunch names it again.
      expect(zone({ data: data({ latestJob: job(), unrequestedRunning: false }) }))
        .toMatchObject({ options: { mode: "request", predecessorJobId: job().id } });
    });

    // « Annuler ce lancement »: offered while a launch waits to a member the database lets cancel it; once canceled, the
    // affaire reads « Annulé », never a failure, and the options launch again with the current preparation.
    it("offers to cancel a launch that waits, then launches again from the options once it is canceled", () => {
      const waiting = request({ state: "blocked", reason: "ITEM_LIST_TO_PREPARE", hasPayer: true, canStart: true, canCancel: true });
      expect(zone({ data: data({ request: waiting }) })).toMatchObject({ options: { mode: "save_only" }, cancel: { requestId: waiting.id } });
      expect(zone({ data: data({ request: { ...waiting, canCancel: false } }) })!.cancel).toBeNull();
      expect(zone({ data: data({ request: waiting }), canOperate: false })!.cancel).toBeNull();
      expect(zone({ data: data({ request: { ...waiting, state: "admitted", reason: null } }) })!.cancel).toBeNull();

      const canceled = request({ state: "superseded", reason: "CANCELED_BY_MEMBER", hasPayer: true, canStart: false, canceledBy: "vous" });
      const model = zone({ data: data({ request: canceled }) });
      expect(model).toMatchObject({ tone: "neutral", status: "Annulé", cancel: null, live: false,
        message: "Lancement annulé par vous avant son démarrage. Le métré se relance depuis ses options.",
        options: { mode: "request", predecessorJobId: null } });
      expect(model!.status).not.toBe("Échoué");
      expect(zone({ data: data({ request: { ...canceled, canceledBy: "Jeanne Martin" } }) })!.message)
        .toBe("Lancement annulé par Jeanne Martin avant son démarrage. Le métré se relance depuis ses options.");
      expect(zone({ data: data({ request: { ...canceled, canceledBy: null } }) })!.message)
        .toBe("Lancement annulé avant son démarrage. Le métré se relance depuis ses options.");
      // A launch canceled on an affaire already read: the relaunch replaces that reading.
      expect(zone({ data: data({ request: canceled, latestJob: job() }) }))
        .toMatchObject({ options: { mode: "request", predecessorJobId: job().id } });
    });

    // « Arrêter le reste du métré »: offered while a launch runs to a member who may operate on the affaire; the server
    // checks the rest again.
    it("offers to stop a running launch to a member who may operate, never a launch that waits or ended", () => {
      const running = request({ state: "admitted", reason: null, hasPayer: true, canStart: false });
      expect(zone({ data: data({ request: running }) })).toMatchObject({ stop: { requestId: running.id }, cancel: null });
      expect(zone({ data: data({ request: running }), canOperate: false })!.stop).toBeNull();
      expect(zone({ data: data({ request: { ...running, state: "blocked", reason: "ITEM_LIST_TO_PREPARE" } }) })!.stop).toBeNull();
      expect(zone({ data: data({ request: { ...running, state: "closed", outcome: "success" } }) })!.stop).toBeNull();
    });

    it("asks for plans when the affaire has none", () => {
      const model = zone({ data: data({ active: false }), dossier: "brief_to_confirm", planFileCount: 0 });
      expect(model).toMatchObject({ message: "Aucun plan à analyser pour le moment.", options: null });
      expect(model!.links).toContainEqual({ key: "plans", kind: "href", label: "Ajouter des plans", href: `/dashboard/affaires/${projectId}/plans` });
    });
  });
});
