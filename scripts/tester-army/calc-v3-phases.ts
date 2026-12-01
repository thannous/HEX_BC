// Phase table shared by the calc-v3 TesterArmy profile (e2e/army/local/calc-v3.config.ts)
// and its owned-stack campaign (scripts/tester-army/calc-v3-campaign.ts). Pure data:
// the profile loads it at config time, so it must not import clients or fixtures.
// Contract and failure modes: docs/testing/tester-army-calc-v3.md.

import { COVERAGE_PHASE_DEFINITIONS, COVERAGE_PHASES } from "./coverage-phases.ts";
import {
  LOGIN_SETUP, OFFER_EMISSION_JOURNEY, OFFER_EMISSION_SELECTION, OFFER_LOGIN_SETUP, RESEND_PORTAL_JOURNEY, RESEND_PORTAL_SELECTION,
} from "./journey-selections.mjs";

export const CALC_V3_PHASES = ["journeys", "components", "numeric", "resume", "access", "offers-zero-price", "offers-purchase-unit", "emission", "emission-v3", "resend-portal", "order-send", "order-send-redirect", "emission-redirect", ...COVERAGE_PHASES] as const;
export type CalcV3Phase = (typeof CALC_V3_PHASES)[number];

/** The developers' long-running local recipe stack (API 45585, DB 33485): never a calc-v3 target. */
export const CALC_V3_FORBIDDEN_PORTS: ReadonlySet<string> = new Set(["45585", "33485"]);

export const CALC_V3_EMAIL_FROM = "ARMY Local <offer@army.invalid>";
/** The test mailbox of a phase whose outgoing e-mails are redirected (docs/testing/email-redirection.md): fictional. */
export const CALC_V3_EMAIL_REDIRECT_TO = "boite-de-test@army.invalid";

export type CalcV3PhaseDefinition = {
  target?: "chromium-desktop" | "chromium-mobile";
  /**
   * production: owned build + next start (every phase since 2.7; the emission phases get the sandbox terms of
   * the owned calc-v3 production profile, src/lib/estimates/pdf-terms-server.ts); development: next dev.
   */
  serverMode: "production" | "development";
  /**
   * The phase sends real offers: the campaign starts the sentinel collector, the profile loads the
   * offer network guard and the collected PDFs are read back (emission and emission-v3 only).
   */
  sentinelCollector?: boolean;
  /**
   * With the collector only. The application redirects its outgoing e-mails to CALC_V3_EMAIL_REDIRECT_TO, as it does
   * by default in development and in production; without it the phase delivers as written (EMAIL_DELIVERY_MODE=live).
   */
  emailRedirect?: boolean;
  /** The first file is the phase's own login setup; each phase runs in its own TesterArmy invocation. */
  tests: readonly string[];
  setupTitle: string;
  /** Passed results expected per file in an unfiltered run, setup included. */
  expected: Readonly<Record<string, number>>;
  /** Applied when no --grep is given; the expected counts describe this selection. */
  defaultGrep?: string;
  /**
   * Journeys red on the unmodified 2.0 base (98408ef0) for a recorded pre-existing
   * reason, kept out of defaultGrep and copied into every phase.json. Reproduce with
   * `--phase <phase> --grep <grep>`; docs/testing/tester-army-calc-v3.md records each cause.
   */
  knownRedAtBase?: { grep: string; journeys: readonly string[] };
  /**
   * Text every PDF received by the sentinel collector must contain in an unfiltered run:
   * the business content of the default selection, not merely a readable file.
   */
  collectedPdfMustContain?: readonly RegExp[];
  maxDuration: number;
};

const CRITICAL_SETUP_TITLE = "authenticate the existing E2E account without provisioning memberships";

export const CALC_V3_PHASE_DEFINITIONS: Readonly<Record<CalcV3Phase, CalcV3PhaseDefinition>> = {
  ...COVERAGE_PHASE_DEFINITIONS,
  journeys: {
    serverMode: "production",
    tests: [
      LOGIN_SETUP,
      "e2e/army/critical/commercial-rounding.e2e.ts",
      "e2e/army/critical/dpgf-import.e2e.ts",
      "e2e/army/local/estimate-totals-order.e2e.ts",
      "e2e/army/local/estimate-create-atomic.e2e.ts",
      "e2e/army/local/estimate-batch-atomic.e2e.ts",
    ],
    setupTitle: CRITICAL_SETUP_TITLE,
    expected: {
      [LOGIN_SETUP]: 1,
      "e2e/army/critical/commercial-rounding.e2e.ts": 2,
      "e2e/army/critical/dpgf-import.e2e.ts": 3,
      "e2e/army/local/estimate-totals-order.e2e.ts": 1,
      "e2e/army/local/estimate-create-atomic.e2e.ts": 3,
      "e2e/army/local/estimate-batch-atomic.e2e.ts": 1,
    },
    maxDuration: 2_400_000,
  },
  components: {
    serverMode: "production",
    tests: [LOGIN_SETUP, "e2e/army/local/generated-ouvrage-components.e2e.ts"],
    setupTitle: CRITICAL_SETUP_TITLE,
    expected: { [LOGIN_SETUP]: 1, "e2e/army/local/generated-ouvrage-components.e2e.ts": 4 },
    maxDuration: 2_400_000,
  },
  numeric: {
    serverMode: "production",
    tests: [LOGIN_SETUP, "e2e/army/local/generated-ouvrage-numeric-entry.e2e.ts"],
    setupTitle: CRITICAL_SETUP_TITLE,
    expected: { [LOGIN_SETUP]: 1, "e2e/army/local/generated-ouvrage-numeric-entry.e2e.ts": 3 },
    maxDuration: 2_400_000,
  },
  resume: {
    serverMode: "production",
    tests: [LOGIN_SETUP, "e2e/army/local/generated-ouvrage-resume.e2e.ts"],
    setupTitle: CRITICAL_SETUP_TITLE,
    expected: { [LOGIN_SETUP]: 1, "e2e/army/local/generated-ouvrage-resume.e2e.ts": 9 },
    defaultGrep: "^GR0[1-9]\\s",
    maxDuration: 3_600_000,
  },
  access: {
    serverMode: "production",
    tests: [LOGIN_SETUP, "e2e/army/local/generated-ouvrage-access.e2e.ts"],
    setupTitle: CRITICAL_SETUP_TITLE,
    expected: { [LOGIN_SETUP]: 1, "e2e/army/local/generated-ouvrage-access.e2e.ts": 1 },
    maxDuration: 900_000,
  },
  // Sub-lots 2.2 (A7, P-08) and 2.9 (P-18): zero-priced supplier offers, units and purchase units,
  // on catalogue records seeded for each phase (docs/testing/estimate-engine-v3-2.2.md, -2.9.md).
  // One phase per file, so the plan can put the two in different group jobs.
  "offers-zero-price": {
    serverMode: "production",
    tests: [LOGIN_SETUP, "e2e/army/local/supplier-offer-zero-price.e2e.ts"],
    setupTitle: CRITICAL_SETUP_TITLE,
    expected: { [LOGIN_SETUP]: 1, "e2e/army/local/supplier-offer-zero-price.e2e.ts": 3 },
    maxDuration: 1_200_000,
  },
  "offers-purchase-unit": {
    serverMode: "production",
    tests: [LOGIN_SETUP, "e2e/army/local/supplier-offer-purchase-unit.e2e.ts"],
    setupTitle: CRITICAL_SETUP_TITLE,
    expected: { [LOGIN_SETUP]: 1, "e2e/army/local/supplier-offer-purchase-unit.e2e.ts": 3 },
    maxDuration: 1_200_000,
  },
  emission: {
    serverMode: "production",
    sentinelCollector: true,
    tests: OFFER_EMISSION_SELECTION,
    setupTitle: "ordinary native ARMY login for local offer profile",
    expected: { [OFFER_LOGIN_SETUP]: 1, [OFFER_EMISSION_JOURNEY]: 5 },
    defaultGrep: "^OF0[1-4L]\\s",
    // OF03 checks the current "PU HT" client header and its exact sale amount.
    // PDFL, EF and NF stay opt-in through --grep.
    // OF01 and OF02 each send one ARMY-OFFER line of 1 u at 20,00 € HT with 20 % VAT.
    collectedPdfMustContain: [
      /ARMY-OFFER-/u,
      /Désignation\s+Qté\s+Unité\s+PU\s+HT\s+Total\s+HT/u,
      /\s1\s+u\s+20,00\s*€\s+20,00\s*€/u,
      /Total\s+HT\s+net\s+20,00\s*€\s+TVA\s+20\s*%\s+sur\s+20,00\s*€\s+4,00\s*€\s+Total\s+TTC\s+24,00\s*€/u,
    ],
    maxDuration: 3_600_000,
  },
  "resend-portal": {
    serverMode: "production",
    sentinelCollector: true,
    tests: RESEND_PORTAL_SELECTION,
    setupTitle: "ordinary native ARMY login for local offer profile",
    expected: { [OFFER_LOGIN_SETUP]: 1, [RESEND_PORTAL_JOURNEY]: 7 },
    maxDuration: 3_600_000,
  },
  // Sub-lot 2.7 (D14, D15, M5): a v3 issued under client contract 2 and calculation payload 6, on a
  // dedicated owner whose tenant policy is at engine 3, plus an engine-1 witness issued first under
  // contract 1 (docs/testing/estimate-engine-v3-2.7.md). Same owned production build, collector and
  // offer guard as `emission`. The phase sends the historical witness and the v3 S2 and S5 offers (S5 twice,
  // V3M01), then an approved S2 (V3M03), and refuses by name the send of a v3 without a unit (V3M04).
  // V3M05 (2.6 merge, 2.7 doc §13) prepares a v3 PDF from the detail page, issues the v3 from the
  // editor and reads the issued detail page (seal, PDF, status actions). V3M06 (Codex review of 3d78d662,
  // 2.7 doc §13.8) prints an issued v3 after its affaire changes and as the second admin of the fixture
  // tenant. The PDFs differ by design, so the content is asserted per PDF by the journeys, not by a
  // pattern shared by every collected PDF.
  "emission-v3": {
    serverMode: "production",
    sentinelCollector: true,
    tests: [OFFER_LOGIN_SETUP, "e2e/army/local/engine-v3-emission.e2e.ts"],
    setupTitle: "ordinary native ARMY login for local offer profile",
    expected: { [OFFER_LOGIN_SETUP]: 1, "e2e/army/local/engine-v3-emission.e2e.ts": 7 },
    maxDuration: 3_600_000,
  },
  // The send of a purchase order to its supplier by e-mail (docs/testing/purchase-order-send.md): a draft of an
  // affaire made through the API from a material request, sent from its page; the collector holds the message and the
  // order as a PDF. Same owned production build, collector and server guard as `emission`; the journeys run under the
  // critical browser guard, which admits the send of an owned order only where the provider is the local collector.
  "order-send": {
    serverMode: "production",
    sentinelCollector: true,
    tests: [OFFER_LOGIN_SETUP, "e2e/army/local/purchase-order-send.e2e.ts"],
    setupTitle: "ordinary native ARMY login for local offer profile",
    expected: { [OFFER_LOGIN_SETUP]: 1, "e2e/army/local/purchase-order-send.e2e.ts": 2 },
    collectedPdfMustContain: [/BON DE COMMANDE/u, /Total\s+HT\s+119,28\s*€/u],
    maxDuration: 1_200_000,
  },
  // The same send while the outgoing e-mails are redirected, the default of the application: the test mailbox
  // receives the message, the supplier named in its subject, and the order says its send was a test.
  "order-send-redirect": {
    serverMode: "production",
    sentinelCollector: true,
    emailRedirect: true,
    tests: [OFFER_LOGIN_SETUP, "e2e/army/local/purchase-order-send-redirect.e2e.ts"],
    setupTitle: "ordinary native ARMY login for local offer profile",
    expected: { [OFFER_LOGIN_SETUP]: 1, "e2e/army/local/purchase-order-send-redirect.e2e.ts": 1 },
    collectedPdfMustContain: [/BON DE COMMANDE/u, /Total\s+HT\s+119,28\s*€/u],
    maxDuration: 1_200_000,
  },
  // TI-691: the offer sent while the outgoing e-mails are redirected, the default of the application. The test mailbox
  // receives it, the client named in its subject; the send answers, and the estimate page says, that it was a test.
  "emission-redirect": {
    serverMode: "production",
    sentinelCollector: true,
    emailRedirect: true,
    tests: OFFER_EMISSION_SELECTION,
    setupTitle: "ordinary native ARMY login for local offer profile",
    expected: { [OFFER_LOGIN_SETUP]: 1, [OFFER_EMISSION_JOURNEY]: 1 },
    defaultGrep: "^RD01\\s",
    // RD01 sends one ARMY-OFFER line of 1 u at 20,00 € HT with 20 % VAT, as OF01 does.
    collectedPdfMustContain: [
      /ARMY-OFFER-/u,
      /Désignation\s+Qté\s+Unité\s+PU\s+HT\s+Total\s+HT/u,
      /\s1\s+u\s+20,00\s*€\s+20,00\s*€/u,
      /Total\s+HT\s+net\s+20,00\s*€\s+TVA\s+20\s*%\s+sur\s+20,00\s*€\s+4,00\s*€\s+Total\s+TTC\s+24,00\s*€/u,
    ],
    maxDuration: 1_200_000,
  },
};

export function isCalcV3Phase(value: unknown): value is CalcV3Phase {
  return typeof value === "string" && (CALC_V3_PHASES as readonly string[]).includes(value);
}

/**
 * The runner's calc-v3 --phase value: one phase, or several distinct ones separated by commas, which then
 * run one after another on the same owned stack, in that order (a group job of the calc-v3 workflow).
 */
export function parseCalcV3Phases(value: string): CalcV3Phase[] {
  const phases = value.split(",");
  if (!phases.every(isCalcV3Phase) || new Set(phases).size !== phases.length) {
    throw new Error(`--phase names one calc-v3 phase, or several distinct ones separated by commas: ${CALC_V3_PHASES.join("|")}.`);
  }
  return phases;
}

/** The scope a runner manifest records for these phases; without a list, the complete campaign. */
export function calcV3Scope(phases: readonly string[] | undefined): string {
  return phases ? `calc-v3-${phases.join(",")}` : "calc-v3";
}
