import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { act, fireEvent, render as mount, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mounted as the app mounts them: the global SWR configuration (a 4 s deduping window).
import { APP_SWR_CONFIG } from "@/app/providers";

import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import type { AffaireRegisterEntry, AffaireRegisterSummary } from "@/lib/affaires/register";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import type { AffaireHubTimelineResult } from "@/lib/affaires/server";
import type { AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";

// The application's link, which follows an address through the router (the page and the shell kept, no reload).
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a data-prefetch={String(prefetch)} data-navigation="router" {...props} />
  ),
}));
vi.mock("@/app/dashboard/_actions/direction", () => ({ updateDirectionAlertStatusAction: vi.fn() }));
// The takeoff zone's own read, which the hub's overview follows live.
vi.mock("@/app/dashboard/affaires/_actions/notes", () => ({
  readAffaireNotesAction: async () => ({ status: "ok", notes: { body: "Visite mardi", revision: "v1" } }),
}));
const { readZone } = vi.hoisted(() => ({ readZone: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ readAffaireTakeoffZoneAction: readZone }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./AffaireFinishLineActions", () => ({ AffaireFinishLineActions: () => null }));
vi.mock("./AffaireOrderDraftsPanel", () => ({ AffaireOrderDraftsPanel: () => null }));

import { AffaireOverview, type AffaireOverviewProps } from "./AffaireOverview";
import { buildAffaireJourney } from "./AffaireJourneyPanel.model";
import { overviewEstimateAction, overviewStepsFact, overviewStatus } from "./AffaireOverview.model";
import { ControlledOverview, OVERVIEW_PROJECT as PROJECT, overviewProps } from "./AffaireOverview.test-utils";

const HUB = `/dashboard/affaires/${PROJECT}`;
type Document = AffaireIntakeWorkspace["documents"][number];

// Fictional pieces of a fictional affaire.
function piece(overrides: Partial<Document> & { documentId: string; fileName: string }): Document {
  return {
    uploadStatus: "uploaded", detectedCategory: "plans", classificationStatus: "classified", classificationSource: "manual",
    confidence: 1, issues: [], ...overrides,
    extractedMetadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [], ...overrides.extractedMetadata },
  };
}
const PLAN = piece({ documentId: "doc-plan", fileName: "Plan RDC fictif.pdf", extractedMetadata: {
  projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [],
  planRevisionProof: { identity: { number: "P-201", building: null, level: null, discipline: null, revision: "B" }, source: "title_block" },
} });
const CCTP = piece({ documentId: "doc-cctp", fileName: "CCTP fictif.pdf", detectedCategory: "cctp" });
const BRIEF = {
  status: "confirme", summary: "Résumé fictif.", projectObject: "Logements fictifs", scope: ["Plomberie"], lots: ["Plomberie sanitaire, R+1"],
  receivedPieces: [], assumptions: [], vigilancePoints: [], missingElements: [], sources: [], uploadId: null,
  lastGeneratedAt: "2026-12-02T09:00:00.000Z", confirmedAt: "2026-12-03T09:00:00.000Z",
} as const;
const WORKSPACE = { documents: [PLAN, CCTP], missingPieces: [], briefDraft: BRIEF } as never;
const PLANS = {
  planSetCount: 1, planFileCount: 2, totalSizeBytes: 0, defaultPlanSetId: null, coveragePercent: null, exceptionCount: null,
  openQuestionsCount: 0, failureReasonLabel: null,
  latestJob: { jobId: "job-1", status: "processing" as const, label: "En cours", reviewVersionId: "version-1", createdAt: "2026-12-04T09:00:00.000Z" },
};
const ZONE = {
  active: true, canOperate: true, confirmedWithoutRequest: false, dossierChangedSinceAnalysis: null, latestJob: null, latestReview: null,
  latestEnd: null, unrequestedRunning: false, viewer: { tenantId: "t", userId: "u" },
  request: {
    id: "request-1", origin: "automatic", state: "admitted", mandateRevision: 1, reason: null, pieces: [], hasPayer: true, payerIsViewer: true,
    createdAt: "2026-12-04T09:00:00.000Z", admittedAt: "2026-12-04T09:05:00.000Z", closedAt: null, outcome: null,
    units: { expected: 4, succeeded: 2, failed: 0, canceled: 0 }, action: null, canStart: false, jobs: [
      { id: "job-1", name: "Plan RDC fictif.pdf", status: "processing", statusLabel: "En cours", failure: null, reviewHref: null,
        createdAt: "2026-12-04T09:05:00.000Z", finishedAt: null },
    ],
  },
} as unknown as AffaireTakeoffZoneData;
const REGISTER: AffaireRegisterSummary = {
  openQuestionsCount: 2, criticalOpenCount: 1, nonCriticalOpenCount: 1, clarifyWithClientCount: 1,
  openAssumptionCount: 1, openMissingPieceCount: 1,
};
const entry = (overrides: Partial<AffaireRegisterEntry>) => ({
  kind: "assumption", code: null, severity: "warning", status: "open", originKind: "ai", scopeType: "project", scopeId: null, scopeRef: null,
  scopeLabel: "Dossier", versionId: null, sourceDocumentId: null, sourceFileName: null, createdBy: null, createdByName: null, updatedBy: null,
  updatedByName: null, createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z", history: [], ...overrides,
}) as AffaireRegisterEntry;
const ENTRIES = [
  entry({ id: "entry-note", text: "Marque de robinetterie imposée", severity: "info" }),
  entry({ id: "entry-blocking", text: "Échelle absente sur le sous-sol", severity: "critical", kind: "missing_piece",
    sourceDocumentId: "doc-plan", sourceFileName: "Plan RDC fictif.pdf" }),
  entry({ id: "entry-settled", text: "Point déjà tranché", status: "validated" }),
];
const VERSIONS: AffaireHubTimelineResult = {
  items: [
    { id: "version-2", project_id: PROJECT, version_number: 2, status: "draft", title: "Variante fictive", updated_at: "2026-12-05T10:00:00.000Z",
      created_at: "2026-12-05T10:00:00.000Z", total_ttc_cents: 0, total_ht_cents: 141_844, currency: "EUR", parent_version_id: null, variant_label: null, author_name: "Agent fictif" },
    { id: "version-1", project_id: PROJECT, version_number: 1, status: "sent", title: null, updated_at: "2026-12-01T10:00:00.000Z",
      created_at: "2026-12-01T10:00:00.000Z", total_ttc_cents: 0, total_ht_cents: 120_000, currency: "EUR", parent_version_id: null, variant_label: null, author_name: null },
  ],
  pagination: { page: 1, page_size: 20, total_count: 2, total_pages: 1, has_prev: false, has_next: false },
};

// The detailed journey remains available for checking the links, gates and live transitions.
function render(view: React.ReactElement) {
  const result = mount(view);
  const toggle = result.queryByRole("button", { name: "Détail du parcours" });
  if (toggle) fireEvent.click(toggle);
  return result;
}

it("starts with independent states and the current action, with later steps folded", () => {
  mount(<AffaireOverview {...overviewProps({ canAddPieces: true, freshStart: true })} />);
  expect(screen.queryByText("Étape 1 sur 7")).toBeNull();
  expect(screen.getByText("À préparer")).toBeVisible();
  expect(screen.getByRole("button", { name: "Ajouter des pièces" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Détail du parcours" })).toHaveAttribute("aria-expanded", "false");
});

// The steps themselves, not the items of a list a step's content holds (the review's tasks).
const steps = () => {
  const list = screen.getByRole("list", { name: "Du plan au prix" });
  return within(list).getAllByRole("listitem").filter((item) => item.parentElement === list);
};
/** How many times a text appears in an element: the card says each fact once. */
const occurrences = (element: HTMLElement, text: string) => (element.textContent ?? "").split(text).length - 1;
/** The step said current: its item, or its row when the row is a link. */
const isCurrent = (step: HTMLElement) => step.getAttribute("aria-current") === "step" || step.querySelector("[aria-current='step']") !== null;

describe("the affaire's overview, from the plan to the price", () => {
  it("leads a new affaire to its pieces, its later steps muted and its total still to come", async () => {
    render(<AffaireOverview {...overviewProps({ studyContent: <p>Bases du devis</p>, canAddPieces: true, freshStart: true })} />);
    const progress = screen.getByRole("tabpanel", { name: "Avancement" });
    const card = within(progress).getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByText("Étape 1 sur 7")).toBeVisible();
    expect(steps().map((step) => step.querySelector("[id$='-title']")?.textContent)).toEqual([
      "Pièces reçues", "Brief à confirmer", "Préparation du métré", "Lecture des plans", "Revue des quantités", "Devis V1", "Remise",
    ]);
    // The current step leads to its place and says what it asks now, with its action.
    expect(within(card).getByRole("link", { name: "1. Pièces reçues" })).toHaveAttribute("href", `${HUB}?view=dossier`);
    expect(within(card).getByRole("button", { name: "Ajouter des pièces" })).toBeVisible();
    // A step still ahead is no link, and has no figure yet.
    expect(within(card).queryByRole("link", { name: "7. Remise" })).toBeNull();
    expect(steps()[6]).toHaveTextContent("Offre à envoyer au client");
    // Its own words say it is still ahead.
    expect(within(steps()[6]).queryByText("à venir")).toBeNull();
    const total = screen.getByRole("region", { name: "Total HT" });
    expect(within(total).getByText("Total HT · V1 brouillon")).toBeVisible();
    expect(within(total).getByText("—")).toBeVisible();
    expect(within(total).getByText("Aucune ligne chiffrée")).toBeVisible();
    // The study's tools stay folded under the steps, whatever the step.
    await userEvent.click(within(card).getByText("Base du devis et métrés"));
    expect(within(card).getByText("Bases du devis")).toBeVisible();
  });

  it("asks to classify a new upload before refreshing an old brief", () => {
    const documents = [piece({ ...PLAN, classificationStatus: "awaiting_launch" })];
    mount(<AffaireOverview {...overviewProps({
      intakeWorkspace: { documents, missingPieces: [], briefDraft: BRIEF, briefOutdated: true } as never,
      onOpenDocuments: vi.fn(),
    })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByText("1 à classer")).toBeVisible();
    expect(within(card).getByRole("button", { name: "Ouvrir les documents" })).toBeVisible();
    expect(within(card).queryByRole("link", { name: "Actualiser le brief" })).toBeNull();
  });

  it("keeps an automatic classification in review until someone verifies it", () => {
    const documents = [piece({ ...PLAN, classificationSource: "ai" })];
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: { documents, missingPieces: [], briefDraft: null },
      onOpenDocuments: vi.fn() })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByRole("button", { name: "Ouvrir les documents" })).toBeVisible();
    expect(within(card).queryByRole("link", { name: "Préparer le brief" })).toBeNull();
  });

  it("shows the plan reading while it runs, and links every step done to its place", () => {
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary: PLANS, takeoffZone: ZONE, takeoffEnabled: true })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByText("Étape 4 sur 7")).toBeVisible();
    const reading = within(card).getByRole("progressbar", { name: "Lecture des plans" });
    expect(reading).toHaveAttribute("aria-valuenow", "50");
    expect(reading).toHaveAttribute("aria-valuetext", "2 plans lus sur 4");
    expect(within(card).getByRole("link", { name: "4. Lecture des plans" })).toHaveAttribute("href", `${HUB}?view=takeoff`);
    expect(within(card).getByRole("link", { name: "Suivre la lecture" })).toHaveAttribute("href", `${HUB}?view=takeoff`);
    expect(within(card).getByRole("link", { name: "1. Pièces reçues" })).toHaveAttribute("href", `${HUB}?view=dossier`);
    expect(within(card).getByRole("link", { name: "2. Brief confirmé" })).toHaveAttribute("href", "#brief");
    expect(within(card).getByRole("link", { name: "3. Préparation du métré" }))
      .toHaveAttribute("href", `${HUB}?view=takeoff&metreOptions=1#metre`);
    expect(steps()[0]).toHaveTextContent("1 plan, 1 CCTP");
    expect(steps()[1]).toHaveTextContent("Plomberie sanitaire, R+1");
  });

  it("keeps a five-line draft with no price in the estimate, even with a confirmed brief", () => {
    render(<AffaireOverview {...overviewProps({
      intakeWorkspace: WORKSPACE, lineCount: 5, totalHtCents: 0,
    })} />);
    const props = overviewProps({ intakeWorkspace: WORKSPACE, lineCount: 5, totalHtCents: 0 });
    expect(overviewStatus(buildAffaireJourney(props), props.currentVersion ?? null).label).toBe("Prix à vérifier");
    expect(screen.queryByText("À remettre")).not.toBeInTheDocument();
    expect(isCurrent(steps()[5])).toBe(true);
    expect(screen.getByRole("link", { name: "6. Devis V1" })).toBeVisible();
  });

  it("keeps the pricing alert after transfer and directs an outdated brief to the dossier", () => {
    const props = overviewProps({ intakeWorkspace: { documents: [PLAN], missingPieces: [], briefDraft: BRIEF,
      briefOutdated: true } as never, lineCount: 5, totalHtCents: 0 });
    expect(overviewStatus(buildAffaireJourney(props), props.currentVersion ?? null).label).toBe("Prix à vérifier");
    mount(<AffaireOverview {...props} />);
    expect(screen.getByRole("link", { name: "Actualiser le brief" })).toHaveAttribute("href", "#brief");
    expect(screen.queryByText("Confirmé")).toBeNull();
    // Said once, by the button.
    expect(occurrences(screen.getByRole("region", { name: "Du plan au prix" }), "ctualise")).toBe(1);
  });

  it.each(["blockingFlags", "warningFlags"])("marks a partial total in %s while the transferred brief awaits review", (group) => {
    render(<AffaireOverview {...overviewProps({
      intakeWorkspace: { documents: [PLAN], missingPieces: [], briefDraft: BRIEF, briefOutdated: true } as never,
      lineCount: 5, totalHtCents: 181191,
      finishLineSummary: { versionId: "version-1", readyToOrder: { status: "unavailable" }, readyToSend: {
        status: group === "blockingFlags" ? "blocked" : "warning", blockingFlags: [], warningFlags: [],
        [group]: [{ key: "missing_price", category: "estimate_quality", count: 2 }],
      } } as never,
    })} />);
    const total = within(screen.getByRole("region", { name: "Total HT" }));
    expect(total.getByText("Total HT provisoire · V1 brouillon")).toBeVisible();
    expect(total.getByText("2 prix d’achat manquants")).toBeVisible();
    expect(steps()[5]).toHaveTextContent("En cours");
    expect(within(steps()[5]).getByRole("link", { name: /Devis V1/ })).toBeVisible();
  });

  it("shows no margin on a sent version whose purchase prices are missing either", () => {
    const sent = overviewProps({ lineCount: 5, totalHtCents: 181191, marginPercent: 0,
      finishLineSummary: { versionId: "version-1", readyToOrder: { status: "unavailable" }, readyToSend: {
        status: "warning", blockingFlags: [], warningFlags: [{ key: "missing_price", category: "estimate_quality", count: 2 }],
      } } as never });
    render(<AffaireOverview {...sent} currentVersion={{ ...sent.currentVersion!, status: "sent" }} />);
    const total = within(screen.getByRole("region", { name: "Total HT" }));
    expect(total.getByText("Total HT · V1 envoyé")).toBeVisible();
    expect(total.getByText("2 prix d’achat manquants · Marge —")).toBeVisible();
  });

  it("opens the estimate from the current chiffrage step, and splits the total where the margin is shown", () => {
    // Lines the structure cannot carry yet keep the study on the estimate.
    render(<AffaireOverview {...overviewProps({
      intakeWorkspace: WORKSPACE, lineCount: 3, totalHtCents: 141_844, marginPercent: 25.9, structureMode: { mode: "needs_update" } as never,
      marginAnalysis: { global: { costCents: 105_077, saleCents: 141_844, marginPercent: 35, marginEurCents: 36_767, marginMultiplier: 1.35,
        globalCoefficient: 1, discountCents: 0 }, sections: [], versionEvolution: [], currentVersionId: "version-1" },
    })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByRole("link", { name: "6. Devis V1" })).toHaveAttribute("href", "/dashboard/estimates/version-1/edit");
    const total = screen.getByRole("region", { name: "Total HT" });
    expect(within(total).getByText(/1\s418,44\s€/)).toBeVisible();
    expect(within(total).getByRole("img", { name: "Répartition du total HT" })).toBeInTheDocument();
    expect(within(total).getByText(/367,67\s€ · 25,9 %/)).toBeVisible();
  });

  it("says the total without its split where the margin is not shown", () => {
    render(<AffaireOverview {...overviewProps({ lineCount: 3, totalHtCents: 141_844 })} />);
    const total = screen.getByRole("region", { name: "Total HT" });
    expect(within(total).getByText(/1\s418,44\s€/)).toBeVisible();
    expect(steps()[5]).toHaveTextContent("3 lignes");
    expect(steps()[5]).not.toHaveTextContent(/€|brouillon/i);
    expect(total).not.toHaveTextContent("3 lignes");
    expect(within(total).queryByRole("img")).toBeNull();
    expect(within(total).queryByText(/marge/i)).toBeNull();
  });
});

describe("the points to handle", () => {
  const workspaceWithUndetectedCategories: NonNullable<AffaireOverviewProps["intakeWorkspace"]> = {
    documents: [PLAN],
    briefDraft: null,
    missingPieces: [
      { code: "missing_dpgf", label: "DPGF manquant", severity: "warning" },
      { code: "missing_cctp", label: "CCTP non détecté", severity: "warning" },
      { code: "missing_bpu_dqe", label: "BPU / DQE non détecté", severity: "warning" },
    ],
  };

  it("offers to add other pieces even after the undetected categories are synced to the register", async () => {
    const onOpenSurface = vi.fn();
    const categories = workspaceWithUndetectedCategories.missingPieces;
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: workspaceWithUndetectedCategories, onOpenSurface,
      registerSummary: { ...REGISTER, criticalOpenCount: 0, clarifyWithClientCount: 0, openMissingPieceCount: categories.length },
      registerEntries: categories.map(({ code, label }) => entry({ id: code, code, text: label, kind: "missing_piece", originKind: "system" })),
    })} />);
    const card = within(screen.getByRole("region", { name: "Points à traiter" }));
    expect(card.queryByText(/Ajouter \d+ pièces? manquantes?/)).not.toBeInTheDocument();
    expect(card.queryByText("CCTP non détecté")).not.toBeInTheDocument();
    await userEvent.click(card.getByRole("button", { name: "Ajouter d’autres pièces" }));
    expect(onOpenSurface).toHaveBeenCalledWith("intake-upload");
  });

  it("shows a named missing piece from the register without the generic prompt", () => {
    const missingPiece = entry({ id: "missing-detail-book", kind: "missing_piece", text: "Ajouter le carnet de détails" });
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: workspaceWithUndetectedCategories,
      registerEntries: [missingPiece], onOpenSurface: vi.fn() })} />);
    const card = within(screen.getByRole("region", { name: "Points à traiter" }));
    expect(card.getByText("Ajouter le carnet de détails")).toBeVisible();
    expect(card.queryByRole("button", { name: "Ajouter d’autres pièces" })).not.toBeInTheDocument();
  });

  it("lists the register's open points one by one, the blocking first and the only one marked", () => {
    render(<AffaireOverview {...overviewProps({ registerSummary: REGISTER, registerEntries: ENTRIES })} />);
    const card = screen.getByRole("region", { name: "Points à traiter" });
    const items = within(within(card).getByRole("list", { name: "Points à traiter" })).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Échelle absente sur le sous-sol");
    expect(within(items[0]).getByText("Bloquant")).toBeVisible();
    // Its source opens the piece; its title leads to its place in the register.
    expect(within(items[0]).getByRole("link", { name: "Plan RDC fictif.pdf" }))
      .toHaveAttribute("href", `${HUB}?view=overview&intakeDocument=doc-plan#intake`);
    const inRegister = within(items[0]).getByRole("link", { name: "Échelle absente sur le sous-sol" });
    expect(inRegister).toHaveAttribute("href", `${HUB}?registerStatus=open&registerSeverity=critical&registerFocus=entry-blocking#register`);
    expect(inRegister).toHaveAttribute("data-navigation", "router");
    expect(items[1]).toHaveTextContent("Marque de robinetterie imposée");
    expect(within(card).getAllByText("Bloquant")).toHaveLength(1);
    // Its one critical point is listed: the summary that counted it gives way to it.
    expect(within(card).queryByText(/à arbitrer/)).toBeNull();
    expect(within(card).getByRole("link", { name: "Ouvrir le registre" })).toHaveAttribute("href", `${HUB}?view=register`);
  });

  it("lists the first points and leads to all of them, with their count, by one link", () => {
    const registerEntries = ["un", "deux", "trois", "quatre", "cinq"].map((name) => entry({ id: `entry-${name}`, text: `Point ${name}` }));
    render(<AffaireOverview {...overviewProps({ registerEntries,
      registerSummary: { ...REGISTER, criticalOpenCount: 0, clarifyWithClientCount: 0, openQuestionsCount: 7 } })} />);
    const card = screen.getByRole("region", { name: "Points à traiter" });
    expect(within(card).getAllByRole("listitem")).toHaveLength(3);
    expect(within(card).getByRole("link", { name: "Tous les points (7)" })).toHaveAttribute("href", `${HUB}?view=register`);
    expect(within(card).queryByText(/au registre/)).toBeNull();
  });

  it("never says there is no point when the register counts some it could not list", () => {
    render(<AffaireOverview {...overviewProps({ registerEntries: [],
      registerSummary: { ...REGISTER, criticalOpenCount: 0, clarifyWithClientCount: 0, openQuestionsCount: 7 } })} />);
    const card = screen.getByRole("region", { name: "Points à traiter" });
    expect(within(card).getByText("7 points à traiter au registre")).toBeVisible();
    expect(within(card).getAllByRole("link")).toHaveLength(1);
    expect(within(card).queryByText(/Aucun point/)).toBeNull();
  });

  // The register is read by its latest changes: an older critical point may be outside the entries read.
  it.each([
    ["a critical point is outside the entries read", 1, ENTRIES.filter((item) => item.severity !== "critical")],
    ["fewer critical points are listed than counted", 2, ENTRIES],
  ] as const)("keeps the critical summary, its words and its way to the critical points, when %s", (_case, criticalOpenCount, registerEntries) => {
    render(<AffaireOverview {...overviewProps({ registerSummary: { ...REGISTER, criticalOpenCount, openQuestionsCount: 3 }, registerEntries })} />);
    const card = screen.getByRole("region", { name: "Points à traiter" });
    const items = within(within(card).getByRole("list", { name: "Points à traiter" })).getAllByRole("listitem");
    const summary = items.find((item) => item.textContent?.includes(`${criticalOpenCount} point${criticalOpenCount > 1 ? "s" : ""} critique`))!;
    expect(summary).toHaveTextContent(/bloque(nt)? la suite du chiffrage/);
    expect(within(summary).getByRole("link", { name: "Ouvrir le registre" }))
      .toHaveAttribute("href", `${HUB}?registerStatus=open&registerSeverity=critical#register`);
  });

  it("says when there is no point open", () => {
    const none = { openQuestionsCount: 0, criticalOpenCount: 0, nonCriticalOpenCount: 0, clarifyWithClientCount: 0, openAssumptionCount: 0, openMissingPieceCount: 0 };
    render(<AffaireOverview {...overviewProps({ registerSummary: none })} />);
    const card = screen.getByRole("region", { name: "Points à traiter" });
    expect(card).not.toHaveTextContent(/\d/);
    expect(within(card).getByText("Aucun point ouvert dans le registre.")).toBeVisible();
  });

  it("brings the first alert into view in « Avancement » when the hub's alerts line asks", () => {
    const ALERT: DirectionSyntheticAlert = {
      alertKey: "alert-1", projectId: PROJECT, projectName: "Résidence fictive", versionId: "version-1", jobId: "job-1",
      latestJobId: null, level: "warning", label: "Quantités hors tendance", reasons: ["Écart fictif."],
      status: "to_process", alertIds: ["a-1"], lotLabels: [],
    };
    const onTabChange = vi.fn();
    const props = overviewProps({ directionAlerts: [ALERT], onTabChange });
    const { rerender } = render(<AffaireOverview {...props} />);
    const point = within(screen.getByRole("list", { name: "Points à traiter" })).getByRole("listitem");
    expect(point).toHaveTextContent("Quantités hors tendance");
    expect(within(point).queryByText("Bloquant")).toBeNull();
    rerender(<AffaireOverview {...props} focusAlertsRequest={1} />);
    expect(point).toHaveFocus();
    expect(onTabChange).toHaveBeenCalledWith("avancement");
  });
});

describe("the dossier's pieces", () => {
  it("opens each piece in the documents' drawer, and the whole dossier in its section", async () => {
    const onSelectSection = vi.fn();
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, onSelectSection })} />);
    const table = screen.getByRole("table", { name: "Pièces de l'affaire" });
    const plan = within(table).getByRole("row", { name: /P-201/ });
    expect(within(plan).getByRole("link", { name: /P-201\s*Plan RDC fictif\.pdf/ }))
      .toHaveAttribute("href", `${HUB}?view=overview&intakeDocument=doc-plan#intake`);
    expect(within(plan).getByText("Plans")).toBeVisible();
    expect(within(plan).getByText("B")).toBeVisible();
    // Every piece is validated: no column says so on each line.
    expect(within(table).queryByRole("columnheader", { name: "État" })).toBeNull();
    const dossier = within(screen.getByRole("region", { name: "Pièces" })).getByRole("link", { name: "Tout le dossier" });
    expect(dossier).toHaveAttribute("href", `${HUB}?view=dossier`);
    await userEvent.click(dossier);
    expect(onSelectSection).toHaveBeenCalledWith("dossier");
  });

  it("puts the pieces that ask for something before the others, with their state, and counts those it leaves out", () => {
    const documents = [...Array.from({ length: 6 }, (_, index) => piece({ documentId: `doc-${index}`, fileName: `Plan ${index}.pdf` })),
      piece({ documentId: "doc-check", fileName: "A relire.pdf", classificationSource: "ai" }),
      piece({ documentId: "doc-dpgf", fileName: "DPGF fictive.xlsx", detectedCategory: "dpgf" })];
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: { documents, missingPieces: [], briefDraft: null }, onImportDpgfPiece: vi.fn() })} />);
    const card = within(screen.getByRole("region", { name: "Pièces" }));
    const rows = card.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent(/A relire\.pdf.*À vérifier/);
    expect(within(rows[1]).getByRole("button", { name: "Importer cette DPGF" })).toBeVisible();
    expect(card.getByRole("link", { name: "Tout le dossier (8)" })).toBeVisible();
  });

  it("does not offer again the DPGF the estimate's lines come from, unless a newer one took its name", () => {
    const dpgf = (over = {}) => piece({ documentId: "doc-dpgf", fileName: "DPGF fictive.xlsx", detectedCategory: "dpgf",
      classificationUpdatedAt: "2026-12-08T08:00:00.000Z", ...over });
    const board = (documents: ReturnType<typeof piece>[], importedLineCount = 12) => <AffaireOverview {...overviewProps({
      intakeWorkspace: { documents, missingPieces: [], briefDraft: null }, onImportDpgfPiece: vi.fn(),
      structureMode: { importedLineCount } as never,
      dpgfSource: { filename: "DPGF fictive.xlsx", importStatus: "completed", importedAt: "2026-12-09T08:00:00.000Z" } as never,
    })} />;
    const other = piece({ documentId: "doc-other", fileName: "DPGF variante.xlsx", detectedCategory: "dpgf" });
    const offers = () => screen.queryAllByRole("button", { name: "Importer cette DPGF" });
    const view = render(board([dpgf(), other]));
    expect(offers()).toHaveLength(1);
    expect(screen.getByRole("row", { name: /DPGF variante\.xlsx.*Importer cette DPGF/ })).toBeVisible();
    // Classed after the import, or twice under that name, it may be another file; without a line left, nothing was imported.
    view.rerender(board([dpgf({ classificationUpdatedAt: "2026-12-10T08:00:00.000Z" })]));
    expect(offers()).toHaveLength(1);
    view.rerender(board([dpgf(), dpgf({ documentId: "doc-copy" })]));
    expect(offers()).toHaveLength(2);
    view.rerender(board([dpgf()], 0));
    expect(offers()).toHaveLength(1);
  });
});

describe("the overview's tabs", () => {
  it("switches in place between progress, activity and versions, by pointer or by keyboard", async () => {
    const onTabChange = vi.fn();
    const classified = { documents: [{ ...PLAN, classificationUpdatedAt: "2026-12-03T08:00:00.000Z" }, CCTP], missingPieces: [], briefDraft: BRIEF } as never;
    render(<ControlledOverview {...overviewProps({
      onTabChange, intakeWorkspace: classified, versions: VERSIONS, versionsCount: 2, registerEntries: ENTRIES,
      registerTimeline: [{ id: "event-1", entryId: "entry-blocking", eventType: "created", entryKind: "missing_piece", entryText: "Échelle absente sur le sous-sol",
        scopeLabel: "Dossier", actorUserId: null, actorUserName: null, comment: null, beforeStatus: null, afterStatus: "open", createdAt: "2026-12-04T12:00:00.000Z" }],
    })} />);
    const tabs = screen.getByRole("tablist", { name: "Vue d’ensemble" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Avancement", "Activité", "Versions 2"]);
    expect(within(tabs).getByRole("tab", { name: "Avancement" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(within(tabs).getByRole("tab", { name: "Activité" }));
    expect(onTabChange).toHaveBeenLastCalledWith("activite");
    // The recent events the page read (each source's latest), not the whole history.
    const activity = screen.getByRole("table", { name: "Activité récente" });
    const rows = within(activity).getAllByRole("row").slice(1);
    // Most recent first: the V2, the register's event, the brief confirmed then prepared, the V1.
    expect(rows[0]).toHaveTextContent("Version V2 créée");
    const v2Event = within(rows[0]).getByRole("link", { name: "Version V2 créée" });
    expect(v2Event).toHaveAttribute("href", "/dashboard/estimates/version-2");
    expect(v2Event).toHaveAttribute("data-navigation", "router");
    // A piece opens in the drawer over this very tab, which stays once it closes.
    expect(within(activity).getByRole("link", { name: "Pièce classée : Plans" }))
      .toHaveAttribute("href", `${HUB}?view=overview&tab=activite&intakeDocument=doc-plan#intake`);
    // An anchor of the page stays a plain link, for the page to hear its hash.
    expect(within(rows[2]).getByRole("link", { name: "Brief confirmé" })).not.toHaveAttribute("data-navigation");
    expect(rows[1]).toHaveTextContent("Entrée créée");
    expect(rows[2]).toHaveTextContent("Brief confirmé");
    expect(rows.at(-1)).toHaveTextContent("Version V1 créée");
    expect(screen.queryByRole("region", { name: "Du plan au prix" })).toBeNull();

    // The arrows move along the tabs; Enter shows the one reached.
    await userEvent.keyboard("{ArrowRight}");
    expect(within(tabs).getByRole("tab", { name: "Versions 2" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onTabChange).toHaveBeenLastCalledWith("versions");
    const versions = screen.getByRole("table", { name: "Versions du devis" });
    const v2 = within(versions).getByRole("row", { name: /V2/ });
    expect(within(v2).getByRole("link", { name: /V2/ })).toHaveAttribute("href", "/dashboard/estimates/version-2");
    expect(within(v2).getByRole("link", { name: /V2/ })).toHaveAttribute("data-navigation", "router");
    expect(v2).toHaveTextContent("Brouillon");
    expect(v2).toHaveTextContent(/1\s418,44\s€/);
    expect(within(versions).getByRole("row", { name: /V1/ })).toHaveTextContent("Envoyé");
  });

  it("opens on the tab its address names", () => {
    render(<AffaireOverview {...overviewProps({ tab: "versions", versions: VERSIONS })} />);
    expect(screen.getByRole("tab", { name: "Versions 2" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("2 versions")).toBeNull();
    expect(screen.getByRole("table", { name: "Versions du devis" })).toBeVisible();
  });

  it("lays the board's two columns out from the overview's own width, in reading order below it", async () => {
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, notesViewer: { id: "user", canEdit: false } })} />);
    expect(await screen.findByText("Visite mardi")).toBeVisible();
    const order = [...document.querySelectorAll("section[aria-label], section[aria-labelledby]")]
      .map((element) => element.getAttribute("aria-label") ?? document.getElementById(element.getAttribute("aria-labelledby")!)?.textContent)
      .filter((name) => ["Du plan au prix", "Total HT", "Points à traiter", "Pièces", "Notes"].includes(name ?? ""));
    expect(order).toEqual(["Du plan au prix", "Total HT", "Points à traiter", "Pièces", "Notes"]);
    const sheet = postcss.parse(readFileSync(join(process.cwd(), "src/components/affaires/AffaireOverview.css"), "utf8"));
    // The overview is the container its columns answer to: the shell's rail and the affaire's column take their part of
    // the screen first.
    const containers: string[] = [];
    sheet.walkDecls("container", (declaration) => { containers.push(`${(declaration.parent as postcss.Rule).selector} ${declaration.value}`); });
    const [, name] = /^\.affaire-overview (\S+) \/ inline-size$/.exec(containers.find((line) => line.startsWith(".affaire-overview ")) ?? "") ?? [];
    expect(name).toBeTruthy();
    const columns: string[] = [];
    sheet.walkAtRules(/^(media|container)$/, (rule) => rule.walkDecls("grid-template-areas", (declaration) => {
      if ((declaration.parent as postcss.Rule).selector === ".affaire-overview-grid") columns.push(`@${rule.name} ${rule.params} ${declaration.value}`);
    }));
    // One threshold, on the overview's own width, where the steps and the pieces take the first column and the total
    // and the points the second.
    expect(columns).toHaveLength(1);
    expect(columns[0]).toMatch(new RegExp(`^@container ${name} \\(width >= \\d+(\\.\\d+)?rem\\) "steps aside" "pieces aside"$`));
  });
});

describe("the plan reading, as the takeoff zone says it", () => {
  type Request = NonNullable<AffaireTakeoffZoneData["request"]>;
  type Job = Request["jobs"][number];
  const job = (status: Job["status"], overrides: Partial<Job> = {}): Job => ({
    id: `job-${status}`, name: "Plan RDC fictif.pdf", status, statusLabel: status, failure: null, reviewHref: null,
    createdAt: "2026-12-04T09:05:00.000Z", finishedAt: null, ...overrides,
  });
  const zoneWith = (request: Partial<Request> | null, overrides: Partial<AffaireTakeoffZoneData> = {}) => ({
    ...ZONE, ...overrides, request: request ? { ...ZONE.request!, admittedAt: null, jobs: [], units: { expected: null, succeeded: 0, failed: 0, canceled: 0 }, ...request } : null,
  }) as AffaireTakeoffZoneData;
  // The plans' summary still says an older analysis ended: the zone, read live, speaks first.
  const OLD_SUMMARY = { ...PLANS, latestJob: { ...PLANS.latestJob, status: "completed" as const } };
  const renderReading = (takeoffZone: AffaireTakeoffZoneData, overrides: Partial<AffaireOverviewProps> = {}) =>
    render(<AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary: OLD_SUMMARY, takeoffZone, takeoffEnabled: true, ...overrides })} />);
  const card = () => screen.getByRole("region", { name: "Du plan au prix" });
  const currentStep = () => steps().find(isCurrent);

  it("reads an admitted request without an analysis yet as a reading in progress, whatever an older one said", () => {
    renderReading(zoneWith({ state: "admitted", admittedAt: "2026-12-04T09:05:00.000Z", units: { expected: 2, succeeded: 0, failed: 0, canceled: 0 } }));
    expect(within(card()).getByText("Étape 4 sur 7")).toBeVisible();
    expect(currentStep()).toHaveTextContent("Lecture des plans");
    expect(card()).not.toHaveTextContent("Lecture terminée");
    expect(within(card()).getByRole("link", { name: "Suivre la lecture" })).toBeVisible();
  });

  it("keeps the preparation current, in words, while a request is being checked or waits for its dossier", () => {
    const { unmount } = renderReading(zoneWith({ state: "evaluating" }));
    expect(currentStep()).toHaveTextContent("Préparation du métré");
    // The row says the reading waits; its content says why, once.
    expect(within(card()).getByText("Lecture en attente")).toBeVisible();
    expect(occurrences(card(), "Dossier confirmé : le Mac connecté vérifie les plans avant de lancer l’analyse détaillée.")).toBe(1);
    expect(steps()[3]).not.toHaveTextContent("Lecture terminée");
    expect(within(card()).getByText("Étape 3 sur 7")).toBeVisible();
    unmount();

    renderReading(zoneWith({ state: "not_eligible", reason: "DOSSIER_PROCESSING" }));
    expect(currentStep()).toHaveTextContent(/Préparation du métré.*Lecture en attente/);
    expect(steps()[2]).not.toHaveTextContent("Lecture terminée");
  });

  it("directs the viewer to the current sources instead of prescribing the last attempt’s plan", () => {
    renderReading(zoneWith({ state: "blocked", reason: "CHATGPT_NOT_CONNECTED", action: "resume" }));
    expect(within(card()).getByText("Métré en attente — vérifiez la source IA.")).toBeVisible();
    expect(card()).not.toHaveTextContent("Forfait ChatGPT non connecté");
    expect(within(card()).getByRole("link", { name: "Ouvrir le métré" })).toBeVisible();
  });

  it("stops at the preparation, its content shown, when the request needs a gesture to start", () => {
    renderReading(zoneWith({ state: "blocked", reason: "MANDATE_REQUIRED" }));
    expect(currentStep()).toHaveTextContent("Préparation du métré");
    // The row says the reading did not start, once; its content says why and what to do, once.
    expect(within(card()).getByText("Lecture non démarrée")).toBeVisible();
    expect(occurrences(card(), "non démarré")).toBe(1);
    expect(occurrences(card(), "La confirmation du dossier n’a engagé aucun forfait ChatGPT.")).toBe(1);
    expect(within(card()).getByRole("link", { name: "Ouvrir le métré" })).toBeVisible();
    expect(within(card()).getByText("Étape 3 sur 7")).toBeVisible();
  });

  it.each([
    ["failed", { outcome: "failure", jobs: [job("action_required", { failure: "Plan illisible" })] }, /L’analyse s’est arrêtée : Plan illisible/],
    ["cancelled", { outcome: "canceled", jobs: [] }, /Analyse annulée/],
  ] as Array<[string, Partial<Request>, RegExp]>)("stops the reading, the step current and its content shown, when the request %s", (_, request, words) => {
    renderReading(zoneWith({ state: "closed", closedAt: "2026-12-04T10:00:00.000Z", ...request }));
    expect(currentStep()).toHaveTextContent("Lecture des plans");
    // The row says when it stopped; its content says why, once.
    expect(steps()[3]).toHaveTextContent("Arrêtée le 4 déc.");
    expect(currentStep()).toHaveTextContent(words);
    expect((card().textContent ?? "").match(new RegExp(words.source, "g"))).toHaveLength(1);
    expect(within(card()).getByRole("link", { name: "Ouvrir le métré" })).toHaveAttribute("href", `${HUB}?view=takeoff`);
    // Never « done »: the preparation is, the reading is not.
    expect(card()).not.toHaveTextContent("Lecture terminée");
    expect(within(card()).getByText("Étape 4 sur 7")).toBeVisible();
  });

  it("ends the reading only when its request closed with its plans read, and goes on to the review", () => {
    renderReading(zoneWith({ state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
      jobs: [job("review_required", { finishedAt: "2026-12-04T10:00:00.000Z" })] }), { plansSummary: PLANS });
    expect(steps()[3]).toHaveTextContent("Terminée le 4 déc.");
    expect(currentStep()).toHaveTextContent("Revue des quantités");
  });

  // The owner's remark: « Lecture terminée » is the reading's fact, said once; the review says where it stands and what
  // is left to do, never the row again under it.
  describe("the review of the quantities", () => {
    const READ = { state: "closed", outcome: "success", closedAt: "2026-12-07T10:00:00.000Z", units: { expected: 3, succeeded: 3, failed: 0, canceled: 0 },
      jobs: [job("review_required", { id: "job-read", finishedAt: "2026-12-07T10:00:00.000Z", reviewHref: "/review-read" })] } as Partial<Request>;
    const readZone = () => zoneWith(READ, { latestReview: job("review_required", { id: "job-read", reviewHref: "/review-read" }) });
    const reviewRow = () => within(card()).getByRole("link", { name: "5. Revue des quantités" });

    it("says the plans read while the finished reading's summary is not read yet, never the reading's end again", () => {
      // The summary still describes an older analysis: none of its counts is borrowed.
      renderReading(readZone(), { plansSummary: { ...OLD_SUMMARY, exceptionCount: 4, coveragePercent: 80 } });
      expect(steps()[3]).toHaveTextContent("Terminée le 7 déc.");
      expect(reviewRow()).toHaveAccessibleDescription("Quantités de 3 plans à valider");
      expect(occurrences(card(), "erminée")).toBe(1);
      expect(card()).not.toHaveTextContent("Lecture terminée");
      expect(card()).not.toHaveTextContent("écart");
      // Under the row: the one action, no title nor sentence restating the row.
      expect(within(currentStep()!).queryByRole("heading")).toBeNull();
      expect(occurrences(card(), "à valider")).toBe(1);
      expect(within(card()).getByRole("link", { name: "Ouvrir la revue" })).toHaveAttribute("href", "/review-read");
    });

    it("says what the list retained on its row, and lists what is left to do with its count, each leading where it is done", () => {
      const summary = { ...PLANS, coveragePercent: 85, exceptionCount: 3, openQuestionsCount: 2, itemDecisions: { listed: 40, pending: 28, retained: 12 },
        latestJob: { ...PLANS.latestJob, jobId: "job-read", status: "review_required" as const } };
      renderReading(readZone(), { plansSummary: summary });
      expect(reviewRow()).toHaveAccessibleDescription("12 postes retenus sur 40 85 % prouvés");
      const tasks = within(currentStep()!).getByRole("list", { name: "À faire" });
      expect(within(tasks).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
        ["3 écarts à trancher", `${HUB}/takeoff/job-read/review?versionId=version-1&view=dpgf&dpgfView=exceptions_only`],
        ["28 postes à valider", `${HUB}/takeoff?posteDecision=pending`],
        ["2 questions ouvertes", `${HUB}?view=register`],
      ]);
      // Each count once: the row does not repeat the tasks, nor the content the row.
      for (const fact of ["3 écarts", "28 postes", "2 questions", "12 postes retenus"]) expect(occurrences(card(), fact)).toBe(1);
      expect(occurrences(card(), "erminée")).toBe(1);
      expect(within(card()).getByRole("link", { name: "Ouvrir la revue" })).toHaveAttribute("href", "/review-read");
    });

    // The review is not done while items of the list wait for a decision, even without any gap.
    it("keeps the review current, without a gap, while items of the list wait for a decision", () => {
      const summary = { ...PLANS, coveragePercent: 100, exceptionCount: 0, itemDecisions: { listed: 40, pending: 28, retained: 12 },
        latestJob: { ...PLANS.latestJob, jobId: "job-read", status: "completed" as const } };
      const done = { ...READ, jobs: [job("completed", { id: "job-read", finishedAt: "2026-12-07T10:00:00.000Z", reviewHref: "/review-read" })] };
      const { unmount } = renderReading(zoneWith(done), { plansSummary: summary });
      expect(currentStep()).toHaveTextContent("Revue des quantités");
      expect(card()).not.toHaveTextContent("sans écart");
      expect(within(currentStep()!).getByRole("link", { name: "28 postes à valider" })).toHaveAttribute("href", `${HUB}/takeoff?posteDecision=pending`);
      unmount();

      // Once none waits, and only then, the review is done.
      renderReading(zoneWith(done), { plansSummary: { ...summary, itemDecisions: { listed: 40, pending: 0, retained: 40 } } });
      expect(steps()[4]).toHaveTextContent("Sans écart · 40 postes retenus sur 40");
      expect(currentStep()).not.toHaveTextContent("Revue des quantités");
    });

    // The brief's automatic takeoff reads the plans outside any estimate version: its summary has no DPGF comparison and
    // no version to review on, and its list's decisions are counted all the same.
    it("counts the list's decisions of a reading made outside any estimate version", () => {
      const summary = { ...PLANS, itemDecisions: { listed: 40, pending: 28, retained: 12 },
        latestJob: { ...PLANS.latestJob, jobId: "job-read", status: "completed" as const, reviewVersionId: null, estimateVersionId: null } };
      const done = { ...READ, jobs: [job("completed", { id: "job-read", finishedAt: "2026-12-07T10:00:00.000Z", reviewHref: "/review-read" })] };
      const { unmount } = renderReading(zoneWith(done), { plansSummary: summary });
      expect(currentStep()).toHaveTextContent("Revue des quantités");
      expect(steps()[4]).toHaveTextContent("12 postes retenus sur 40");
      const tasks = within(currentStep()!).getByRole("list", { name: "À faire" });
      expect(within(tasks).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
        ["28 postes à valider", `${HUB}/takeoff?posteDecision=pending`],
      ]);
      unmount();

      renderReading(zoneWith(done), { plansSummary: { ...summary, itemDecisions: { listed: 40, pending: 0, retained: 40 } } });
      expect(steps()[4]).toHaveTextContent("40 postes retenus sur 40");
      expect(currentStep()).not.toHaveTextContent("Revue des quantités");
    });

    // Items waiting never hold the work back once it went on: the estimate has lines, a later step is current; the review
    // stays not done, its row saying what waits.
    it("lets the work go on once the estimate has lines, the review not done and saying what waits", () => {
      const summary = { ...PLANS, coveragePercent: 100, exceptionCount: 0, itemDecisions: { listed: 40, pending: 28, retained: 12 },
        latestJob: { ...PLANS.latestJob, jobId: "job-read", status: "completed" as const } };
      const done = { ...READ, jobs: [job("completed", { id: "job-read", finishedAt: "2026-12-07T10:00:00.000Z", reviewHref: "/review-read" })] };
      renderReading(zoneWith(done, { latestReview: done.jobs![0] }), { plansSummary: summary, lineCount: 3 });
      // The version has its lines: the work went on to the remise.
      expect(currentStep()).toHaveTextContent("Remise");
      expect(isCurrent(steps()[4])).toBe(false);
      expect(steps()[4]).not.toHaveAttribute("data-state", "done");
      // The review stays reachable: its row leads to it, what waits is listed under it, each leading where it is done.
      expect(reviewRow()).toHaveAttribute("href", "/review-read");
      expect(reviewRow()).toHaveAccessibleDescription("12 postes retenus sur 40 100 % prouvés");
      expect(within(steps()[4]).getByRole("link", { name: "28 postes à valider" })).toHaveAttribute("href", `${HUB}/takeoff?posteDecision=pending`);
    });
  });

  // The takeoff zone puts an analysis running outside the stored request first (launched before the activation, or newer
  // than a request closed earlier): the overview never ends the reading on the old request nor points to its result.
  it("follows an analysis running outside a closed request, whatever that request ended with", () => {
    const closed: Partial<Request> = { state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
      jobs: [job("review_required", { finishedAt: "2026-12-04T10:00:00.000Z", reviewHref: "/old-review" })] };
    const outside = job("processing", { id: "job-outside", createdAt: "2026-12-05T09:00:00.000Z" });
    const { unmount } = renderReading(zoneWith(closed, { unrequestedRunning: true, latestJob: outside }), { plansSummary: PLANS });
    expect(currentStep()).toHaveTextContent("Lecture des plans");
    expect(currentStep()).toHaveTextContent("Lecture en cours");
    expect(card()).not.toHaveTextContent("Terminée le 4 déc.");
    expect(within(card()).getByText("Étape 4 sur 7")).toBeVisible();
    unmount();

    // A newer analysis in flight that the closed request does not hold reads the same, and a stopped request too.
    renderReading(zoneWith({ state: "closed", outcome: "canceled", closedAt: "2026-12-04T10:00:00.000Z" }, { latestJob: outside }));
    expect(currentStep()).toHaveTextContent("Lecture en cours");
    expect(within(card()).queryByText("Lecture arrêtée")).toBeNull();
  });

  it("reads a request another replaced as nothing: the preparation is to do", () => {
    renderReading(zoneWith({ state: "superseded" }), { plansSummary: PLANS && { ...PLANS, latestJob: null } });
    expect(currentStep()).toHaveTextContent("Préparation du métré");
    expect(within(card()).getByRole("link", { name: "Préparer le métré" })).toHaveAttribute("href", `${HUB}?view=takeoff&metreOptions=1#metre`);
  });

  // The hub opens on the overview: an analysis that starts, progresses or ends while it is open moves its steps without a
  // navigation, read again with the takeoff zone's own read when the affaire's takeoff marker moved, never on a timer.
  describe("followed live on the hub", () => {
    const marker = { value: "m1" };
    const checks: number[] = [];
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const live = (request: Partial<Request>) => ({ ...zoneWith(request), activityMarker: marker.value }) as AffaireTakeoffZoneData;
    /** The affaire's takeoff moves: its marker changes, and the zone's read answers the new state. */
    const moves = (next: string, request: Partial<Request>) => {
      marker.value = next;
      readZone.mockResolvedValue({ ok: true, data: live(request) });
    };
    const WAITING: Partial<Request> = { state: "evaluating" };
    const RUNNING: Partial<Request> = { state: "admitted", admittedAt: "2026-12-04T09:05:00.000Z", units: { expected: 2, succeeded: 1, failed: 0, canceled: 0 },
      jobs: [job("processing")] };
    const DONE: Partial<Request> = { state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
      units: { expected: 2, succeeded: 2, failed: 0, canceled: 0 }, jobs: [job("review_required", { finishedAt: "2026-12-04T10:00:00.000Z" })] };
    const renderLive = (takeoffOnView: boolean) => {
      const overview = (onView: boolean) => <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary: OLD_SUMMARY, takeoffZone: live(WAITING), takeoffEnabled: true,
          takeoffOnView: onView })} />
      </SWRConfig>;
      const view = render(overview(takeoffOnView));
      return { ...view, setOnView: (onView: boolean) => view.rerender(overview(onView)) };
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
      vi.setSystemTime(new Date("2026-12-04T09:10:00.000Z"));
      marker.value = "m1";
      checks.length = 0;
      readZone.mockReset();
      vi.stubGlobal("fetch", vi.fn(async (url: string) => {
        expect(url).toBe(`/api/takeoff/activity-center/marker?project_id=${PROJECT}`);
        checks.push(Date.now());
        return new Response(JSON.stringify({ ok: true, data: { marker: marker.value, pace: "reading", viewer: ZONE.viewer } }));
      }));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });

    it("moves the reading step from waiting to running to done as the analysis starts and ends, without a navigation", async () => {
      renderLive(true);
      await advance(100);
      expect(currentStep()).toHaveTextContent("Préparation du métré");
      expect(within(card()).getByText("Lecture en attente")).toBeVisible();
      expect(readZone).not.toHaveBeenCalled();

      moves("m2", RUNNING);
      await advance(10_000);
      expect(readZone).toHaveBeenCalledTimes(1);
      expect(readZone).toHaveBeenCalledWith({ projectId: PROJECT });
      expect(currentStep()).toHaveTextContent("Lecture des plans");
      expect(steps()[3]).toHaveTextContent("50 %");
      expect(within(card()).getByRole("link", { name: "Suivre la lecture" })).toBeVisible();

      moves("m3", DONE);
      await advance(10_000);
      expect(readZone).toHaveBeenCalledTimes(2);
      expect(steps()[3]).toHaveTextContent("Terminée le 4 déc.");
      expect(currentStep()).toHaveTextContent("Revue des quantités");
      // Nothing more is read while the marker stays.
      await advance(60_000);
      expect(readZone).toHaveBeenCalledTimes(2);
    });

    // Watched to its end: the summary the page holds saw the analysis still running, so it describes none of its result
    // and lacks the list's decisions; it is read again once, and its count shows.
    it("reads the summary and the list's decisions once the analysis it saw running has ended", async () => {
      const ENDED = job("completed", { id: "job-processing", finishedAt: "2026-12-04T10:00:00.000Z", reviewHref: "/review-ended" });
      const ended = { ...zoneWith({ state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
        units: { expected: 1, succeeded: 1, failed: 0, canceled: 0 }, jobs: [ENDED] }, { latestJob: ENDED, latestReview: ENDED }),
      activityMarker: "m2" } as AffaireTakeoffZoneData;
      const summaryOf = (status: "processing" | "completed", itemDecisions?: { listed: number; pending: number; retained: number } | null) =>
        ({ ...PLANS, coveragePercent: 100, exceptionCount: 0, latestJob: { ...PLANS.latestJob, jobId: "job-processing", status },
          ...(itemDecisions !== undefined && { itemDecisions }) });
      const reloadPlansSummary = vi.fn();
      const overview = (plansSummary: AffaireOverviewProps["plansSummary"]) => <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary, takeoffZone: live(RUNNING), takeoffEnabled: true,
          takeoffOnView: true, reloadPlansSummary })} />
      </SWRConfig>;
      const view = render(overview(summaryOf("processing", null)));
      await advance(100);
      expect(reloadPlansSummary).not.toHaveBeenCalled();

      marker.value = "m2";
      readZone.mockResolvedValue({ ok: true, data: ended });
      await advance(10_000);
      expect(currentStep()).toHaveTextContent("Revue des quantités");
      expect(card()).not.toHaveTextContent("sans écart");
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);

      view.rerender(overview(summaryOf("completed", { listed: 40, pending: 28, retained: 12 })));
      expect(within(card()).getByRole("link", { name: "5. Revue des quantités" })).toHaveAccessibleDescription("12 postes retenus sur 40 100 % prouvés");
      expect(within(currentStep()!).getByRole("link", { name: "28 postes à valider" })).toBeVisible();
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);
    });

    // A summary of the ended analysis without the list's decisions (the page opened on another section, a poll) asks
    // for them once, and only while the overview is on view; shown again, at most once in 30 s.
    // Opened on the overview with a summary whose count the server could not read: the count is asked once, at once.
    it("asks once for the list's decisions a summary lacks when the overview opens on view", async () => {
      const ENDED = job("completed", { id: "job-open", finishedAt: "2026-12-04T10:00:00.000Z", reviewHref: "/review-open" });
      const ended = { ...zoneWith({ state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
        units: { expected: 1, succeeded: 1, failed: 0, canceled: 0 }, jobs: [ENDED] }, { latestJob: ENDED, latestReview: ENDED }),
      activityMarker: "m1" } as AffaireTakeoffZoneData;
      const summary = { ...PLANS, coveragePercent: 100, exceptionCount: 0,
        latestJob: { ...PLANS.latestJob, jobId: "job-open", status: "completed" as const } };
      const reloadPlansSummary = vi.fn();
      render(<SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary: summary, takeoffZone: ended, takeoffEnabled: true,
          takeoffOnView: true, reloadPlansSummary })} />
      </SWRConfig>);
      await advance(100);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);
      await advance(60_000);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);
    });

    // The analysis ended between the server's two parallel reads: the zone says it ended, the summary still saw it
    // running. The summary is read again once, at once.
    it("reads the summary again once when the page opens on an ended analysis its summary saw running", async () => {
      const ENDED = job("completed", { id: "job-raced", finishedAt: "2026-12-04T10:00:00.000Z", reviewHref: "/review-raced" });
      const ended = { ...zoneWith({ state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
        units: { expected: 1, succeeded: 1, failed: 0, canceled: 0 }, jobs: [ENDED] }, { latestJob: ENDED, latestReview: ENDED }),
      activityMarker: "m1" } as AffaireTakeoffZoneData;
      const stale = { ...PLANS, coveragePercent: 100, exceptionCount: 0, itemDecisions: null,
        latestJob: { ...PLANS.latestJob, jobId: "job-raced", status: "processing" as const } };
      const reloadPlansSummary = vi.fn();
      render(<SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary: stale, takeoffZone: ended, takeoffEnabled: true,
          takeoffOnView: true, reloadPlansSummary })} />
      </SWRConfig>);
      await advance(100);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);
      expect(card()).not.toHaveTextContent("sans écart");
      await advance(60_000);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);
    });

    // Back through the browser's history after deciding postes: the overview comes back with the counts it had, mounted
    // again; that is a return, and the counts are asked again (once in 30 s at most).
    it("asks for the list's decisions again when the overview comes back through the browser's history", async () => {
      const ENDED = job("completed", { id: "job-back", finishedAt: "2026-12-04T10:00:00.000Z", reviewHref: "/review-back" });
      const ended = { ...zoneWith({ state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
        units: { expected: 1, succeeded: 1, failed: 0, canceled: 0 }, jobs: [ENDED] }, { latestJob: ENDED, latestReview: ENDED }),
      activityMarker: "m1" } as AffaireTakeoffZoneData;
      const counted = { ...PLANS, coveragePercent: 100, exceptionCount: 0, itemDecisions: { listed: 40, pending: 28, retained: 12 },
        latestJob: { ...PLANS.latestJob, jobId: "job-back", status: "completed" as const } };
      const reloadPlansSummary = vi.fn();
      const overview = () => <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary: counted, takeoffZone: ended, takeoffEnabled: true,
          takeoffOnView: true, reloadPlansSummary })} />
      </SWRConfig>;
      const first = render(overview());
      await advance(100);
      const before = reloadPlansSummary.mock.calls.length;
      first.unmount();
      vi.setSystemTime(new Date("2026-12-04T11:00:00.000Z"));
      render(overview());
      await advance(100);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(before + 1);
    });

    it("asks for the list's decisions while on view only, again when shown again, never more than once in 30 s", async () => {
      const ENDED = job("completed", { id: "job-done", finishedAt: "2026-12-04T10:00:00.000Z", reviewHref: "/review-done" });
      const ended = { ...zoneWith({ state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
        units: { expected: 1, succeeded: 1, failed: 0, canceled: 0 }, jobs: [ENDED] }, { latestJob: ENDED, latestReview: ENDED }),
      activityMarker: "m1" } as AffaireTakeoffZoneData;
      const summary = (itemDecisions?: { listed: number; pending: number; retained: number }) => ({ ...PLANS, coveragePercent: 100,
        exceptionCount: 0, latestJob: { ...PLANS.latestJob, jobId: "job-done", status: "completed" as const },
        ...(itemDecisions && { itemDecisions }) });
      const reloadPlansSummary = vi.fn();
      const overview = (onView: boolean, plansSummary: AffaireOverviewProps["plansSummary"]) =>
        <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
          <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary, takeoffZone: ended, takeoffEnabled: true,
            takeoffOnView: onView, reloadPlansSummary })} />
        </SWRConfig>;
      const view = render(overview(false, summary()));
      await advance(100);
      expect(reloadPlansSummary).not.toHaveBeenCalled();
      view.rerender(overview(true, summary()));
      await advance(100);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);

      // Its count read, the overview left and shown again: once, then not again within 30 s, nor on the tab's return.
      const counted = summary({ listed: 40, pending: 0, retained: 40 });
      view.rerender(overview(true, counted));
      view.rerender(overview(false, counted));
      view.rerender(overview(true, counted));
      await advance(100);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(2);
      view.rerender(overview(false, counted));
      view.rerender(overview(true, counted));
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(reloadPlansSummary).toHaveBeenCalledTimes(2);
      await advance(30_000);
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(reloadPlansSummary).toHaveBeenCalledTimes(3);
    });

    it("reads nothing while another section of the hub is shown, and once when the overview is shown again", async () => {
      const { setOnView } = renderLive(false);
      await advance(100);
      moves("m2", RUNNING);
      await advance(60_000);
      expect(readZone).not.toHaveBeenCalled();
      setOnView(true);
      await advance(100);
      expect(readZone).toHaveBeenCalledTimes(1);
      expect(currentStep()).toHaveTextContent("Lecture des plans");
    });

    // The page was served with a draft ready to send (its lines, its dossier confirmed, its last analysis ended): the
    // journey says Remise from that summary, which a new analysis started meanwhile does not refresh.
    it("leaves the remise of a draft ready to send for the reading, then its review, when another analysis starts while the overview is open", async () => {
      const READ: Partial<Request> = { state: "closed", outcome: "success", closedAt: "2026-12-04T08:00:00.000Z",
        jobs: [job("completed", { finishedAt: "2026-12-04T08:00:00.000Z" })] };
      // The page's summary describes that last analysis, read without a gap.
      const summary = { ...OLD_SUMMARY, exceptionCount: 0, latestJob: { ...OLD_SUMMARY.latestJob, jobId: "job-completed" } };
      render(<SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary: summary, takeoffZone: live(READ), takeoffEnabled: true,
          takeoffOnView: true, lineCount: 3, totalHtCents: 141_844 })} />
      </SWRConfig>);
      await advance(100);
      expect(currentStep()).toHaveTextContent("Remise");
      expect(within(card()).getByText("Étape 7 sur 7")).toBeVisible();

      moves("m2", WAITING);
      await advance(10_000);
      expect(currentStep()).toHaveTextContent("Préparation du métré");
      expect(within(card()).getByText("Lecture en attente")).toBeVisible();
      expect(isCurrent(steps()[6])).toBe(false);
      expect(steps()[6]).toHaveTextContent("Offre à envoyer au client");

      moves("m3", RUNNING);
      await advance(10_000);
      expect(currentStep()).toHaveTextContent("Lecture des plans");
      expect(within(card()).getByText("Étape 4 sur 7")).toBeVisible();
      expect(within(card()).getByRole("link", { name: "Suivre la lecture" })).toBeVisible();
      // The steps before it stay done; the remise waits its turn.
      expect(within(card()).getByRole("link", { name: "1. Pièces reçues" })).toBeVisible();
      expect(within(card()).getByRole("link", { name: "2. Brief confirmé" })).toBeVisible();
      expect(isCurrent(steps()[6])).toBe(false);
      expect(steps()[6]).toHaveTextContent("Offre à envoyer au client");

      moves("m4", DONE);
      await advance(10_000);
      expect(currentStep()).toHaveTextContent("Revue des quantités");
      expect(within(card()).getByText("Étape 5 sur 7")).toBeVisible();
      expect(currentStep()).toHaveTextContent("Quantités de 2 plans à valider");
    });

    // The zone reads its analyses without their gaps: an analysis that ends reads « completed », and only the plans'
    // summary of that very analysis says whether its quantities have gaps.
    it("never says the quantities are without gap for an analysis that ended while the overview was open, until its own summary says so", async () => {
      const ENDED = job("completed", { id: "job-new", finishedAt: "2026-12-04T10:00:00.000Z", reviewHref: "/review-new" });
      const ended = { ...zoneWith({ state: "closed", outcome: "success", closedAt: "2026-12-04T10:00:00.000Z",
        units: { expected: 1, succeeded: 1, failed: 0, canceled: 0 }, jobs: [ENDED] }, { latestJob: ENDED, latestReview: ENDED }),
      activityMarker: "m2" } as AffaireTakeoffZoneData;
      // The summary the page was served with: an older analysis, read without a gap.
      // Read with the list's decisions (the overview's reload): this affaire has no list.
      const summaryOf = (jobId: string, exceptionCount: number) => ({ ...PLANS, coveragePercent: 90, exceptionCount, itemDecisions: null,
        latestJob: { ...PLANS.latestJob, jobId, status: exceptionCount ? "review_required" as const : "completed" as const } });
      const reloadPlansSummary = vi.fn();
      const overview = (plansSummary: AffaireOverviewProps["plansSummary"]) => <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>
        <AffaireOverview {...overviewProps({ intakeWorkspace: WORKSPACE, plansSummary, takeoffZone: live(RUNNING), takeoffEnabled: true,
          takeoffOnView: true, reloadPlansSummary })} />
      </SWRConfig>;
      const view = render(overview(summaryOf("job-1", 0)));
      await advance(100);
      expect(reloadPlansSummary).not.toHaveBeenCalled();

      marker.value = "m2";
      readZone.mockResolvedValue({ ok: true, data: ended });
      await advance(10_000);
      expect(steps()[3]).toHaveTextContent("Terminée le 4 déc.");
      // The review is to do, its action shown, no count nor proof borrowed from the older analysis.
      expect(currentStep()).toHaveTextContent("Revue des quantités");
      expect(card()).not.toHaveTextContent("sans écart");
      expect(card()).not.toHaveTextContent("prouvés");
      expect(within(card()).getByRole("link", { name: "Ouvrir la revue" })).toHaveAttribute("href", "/review-new");
      // The summary is read again once, through the dossier's own read.
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);
      await advance(60_000);
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);

      // Its own summary arrives: it counts its gaps.
      view.rerender(overview(summaryOf("job-new", 211)));
      expect(within(card()).getByRole("link", { name: "211 écarts à trancher" })).toHaveAttribute("href",
        `${HUB}/takeoff/job-new/review?versionId=version-1&view=dpgf&dpgfView=exceptions_only`);
      expect(steps()[4]).toHaveTextContent("90 % prouvés");
      // Without a gap, and only then, the review is done.
      view.rerender(overview(summaryOf("job-new", 0)));
      expect(steps()[4]).toHaveTextContent("Quantités proposées sans écart");
      expect(steps().find(isCurrent)).not.toHaveTextContent("Revue des quantités");
      expect(reloadPlansSummary).toHaveBeenCalledTimes(1);
    });
  });
});

describe("what the overview offers each member", () => {
  const NO_READING = { ...PLANS, latestJob: null };
  const NEVER_LAUNCHED = { ...ZONE, request: null } as AffaireTakeoffZoneData;

  it("offers the preparation only to a member the takeoff zone lets launch it, never in a director's review", () => {
    const props = { intakeWorkspace: WORKSPACE, plansSummary: NO_READING, takeoffEnabled: true };
    const { unmount } = render(<AffaireOverview {...overviewProps({ ...props, takeoffZone: { ...NEVER_LAUNCHED, canOperate: false } })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByText("Étape 3 sur 7")).toBeVisible();
    expect(within(card).queryByRole("link", { name: "Préparer le métré" })).toBeNull();
    expect(within(card).queryByRole("link", { name: "3. Préparation du métré" })).toBeNull();
    expect(within(card).getByText("Un membre qui chiffre l’affaire doit préparer les plans.")).toBeVisible();
    unmount();

    render(<AffaireOverview {...overviewProps({ ...props, takeoffZone: NEVER_LAUNCHED, readOnlyReview: true })} />);
    expect(screen.queryByRole("link", { name: "Préparer le métré" })).toBeNull();
  });

  it("leads the chiffrage step to the estimate's creation only for a member who may create one", () => {
    const { unmount } = render(<AffaireOverview {...overviewProps({ currentVersion: null, intakeWorkspace: WORKSPACE })} />);
    expect(screen.queryByRole("link", { name: "6. Chiffrage" })).toBeNull();
    unmount();
    render(<AffaireOverview {...overviewProps({ currentVersion: null, intakeWorkspace: WORKSPACE, canCreateEstimate: true })} />);
    expect(screen.getByRole("link", { name: "6. Chiffrage" })).toHaveAttribute("href", `/dashboard/estimates/new?projectId=${PROJECT}`);
  });

  it("opens the current version for whoever reads it, and offers its creation only to a member who may create one", () => {
    const version = { id: "version-1", status: "sent" as const };
    expect(overviewEstimateAction(PROJECT, version, false)).toEqual({ label: "Ouvrir le chiffrage", href: "/dashboard/estimates/version-1" });
    expect(overviewEstimateAction(PROJECT, null, false)).toBeNull();
    expect(overviewEstimateAction(PROJECT, null, true)).toEqual({ label: "Créer le chiffrage", href: `/dashboard/estimates/new?projectId=${PROJECT}` });
  });
});

describe("steps the work passed by", () => {
  it("says « sans objet » and why for the takeoff an affaire never used, and reads an accepted remise done", () => {
    render(<AffaireOverview {...overviewProps({
      intakeWorkspace: WORKSPACE, takeoffEnabled: false, lineCount: 3, totalHtCents: 120_000,
      currentVersion: { id: "version-1", status: "accepted", versionNumber: 1 },
    })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    for (const index of [2, 3, 4]) {
      expect(within(steps()[index]).getByText("sans objet")).toBeVisible();
      expect(within(steps()[index]).queryByText("à venir")).toBeNull();
    }
    expect(steps()[2]).toHaveTextContent("Métré non utilisé pour cette affaire");
    expect(occurrences(card, "Métré non utilisé")).toBe(1);
    // Done wins over current: no step is current once the client accepted.
    expect(steps().some(isCurrent)).toBe(false);
    expect(within(card).getByText("4 étapes sur 4 faites, 3 sans objet")).toBeVisible();
  });

  it("passes by the dossier and the takeoff of an affaire priced by hand without either", () => {
    render(<AffaireOverview {...overviewProps({ takeoffEnabled: true, lineCount: 2, totalHtCents: 50_000 })} />);
    expect(steps()[0]).toHaveTextContent("Chiffrée sans dossier");
    expect(steps()[2]).toHaveTextContent("Aucun plan au dossier");
    expect(within(steps()[6]).queryByText("à venir")).toBeNull();
    expect(screen.getByText("Étape 7 sur 7")).toBeVisible();
  });

  it("counts the steps done in words that agree with the count", () => {
    const states = (...list: Array<"done" | "upcoming" | "skipped">) => list.map((state) => ({ state }));
    expect(overviewStepsFact(states("upcoming", "upcoming"))).toBe("0 étape sur 2 faite");
    expect(overviewStepsFact(states("done", "upcoming", "skipped"))).toBe("1 étape sur 2 faite, 1 sans objet");
    expect(overviewStepsFact(states("done", "done", "done"))).toBe("3 étapes sur 3 faites");
  });
});

describe("an affaire without any piece, on its overview", () => {
  // What the step asks of the page: the dossier's upload (the file picker, dropped files) and Google Drive, heard by
  // the hub's intake and its Drive dialog.
  const requests = () => vi.mocked(document.dispatchEvent).mock.calls.map(([event]) => event as CustomEvent)
    .filter((event) => ["cockpit-open-surface", "affaire-open-google-drive-import"].includes(event.type))
    .map((event) => ({ type: event.type, detail: event.detail as Record<string, unknown> }));
  beforeEach(() => { vi.spyOn(document, "dispatchEvent"); });
  afterEach(() => { vi.mocked(document.dispatchEvent).mockRestore(); });

  it("keeps the board, the add-pieces step current and the others to come, with the dossier's sources in small", async () => {
    render(<AffaireOverview {...overviewProps({ takeoffEnabled: true, currentVersion: null, canCreateEstimate: true, canAddPieces: true, freshStart: true })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByText("Étape 1 sur 7")).toBeVisible();
    const [pieces, ...later] = steps();
    expect(isCurrent(pieces)).toBe(true);
    expect(pieces).toHaveTextContent("Aucune pièce dans le dossier de travail");
    for (const step of later) {
      expect(isCurrent(step)).toBe(false);
      // Still ahead, in its own words or as « à venir ».
      expect(step).toHaveTextContent(/à venir|Préparé à partir|Aucun plan|À lancer après|Après la lecture|Offre à envoyer/);
    }
    // The step in small: its name, the add action, Drive and the manual path; never the dossier's full step.
    expect(within(card).getByRole("group", { name: "Ajouter les pièces" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Ajoutez le dossier de consultation" })).toBeNull();
    expect(screen.queryByText(/^Étape 1 sur 6/)).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "Ajouter des pièces" }));
    await userEvent.click(within(card).getByRole("button", { name: "Choisir dans Drive" }));
    const asked = requests();
    expect(asked[0]).toEqual({ type: "cockpit-open-surface",
      detail: expect.objectContaining({ projectId: PROJECT, surfaceId: "intake-upload", triggerFilePicker: true }) });
    expect(asked[1].detail).toEqual(expect.objectContaining({ projectId: PROJECT }));
    expect(within(card).getByRole("link", { name: "Continuer en manuel" })).toHaveAttribute("href", `/dashboard/estimates/new?projectId=${PROJECT}`);
    // No piece, no table: the cards without data say so honestly, the pieces' table is left out.
    expect(screen.queryByRole("region", { name: "Pièces" })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Total HT" })).getByText("Aucun devis pour l’instant")).toBeVisible();
  });

  it("takes files dropped on the step to the dossier's upload", () => {
    render(<AffaireOverview {...overviewProps({ canAddPieces: true, freshStart: true })} />);
    const step = screen.getByRole("group", { name: "Ajouter les pièces" });
    const file = new File(["fictif"], "Plan fictif.pdf", { type: "application/pdf" });
    fireEvent.drop(step, { dataTransfer: { files: [file] } });
    expect(requests().at(-1)).toEqual({ type: "cockpit-open-surface",
      detail: expect.objectContaining({ projectId: PROJECT, surfaceId: "intake-upload", files: [file] }) });
  });

  it("leaves an affaire that once held pieces to the documents, not the small step", () => {
    render(<AffaireOverview {...overviewProps({ canAddPieces: true })} />);
    expect(screen.queryByRole("group", { name: "Ajouter les pièces" })).toBeNull();
  });

  it("only says the dossier is empty to a member who may not add pieces", () => {
    render(<AffaireOverview {...overviewProps({ readOnlyReview: true, canAddPieces: true, freshStart: true })} />);
    const card = screen.getByRole("region", { name: "Du plan au prix" });
    expect(within(card).getByText("Aucune pièce n’a encore été ajoutée à l’affaire.")).toBeVisible();
    expect(within(card).queryByRole("button", { name: "Ajouter des pièces" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Choisir dans Drive" })).toBeNull();
    expect(within(card).queryByRole("link", { name: "Continuer en manuel" })).toBeNull();
  });
});
