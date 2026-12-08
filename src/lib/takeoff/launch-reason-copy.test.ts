import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { sayTakeoffReason, TAKEOFF_REASON_COPY, translateTakeoffReason } from "@/lib/takeoff/launch-reason-copy";
import {
  describePlansWithoutCopy, describeTakeoffLaunchCancel, describeTakeoffLaunchReason, describeTakeoffLaunchReasonWithKey, describeTakeoffRelaunchChoice,
  describeTakeoffRelaunchWithoutPlans, TAKEOFF_KEY_LIMIT_REACHED_NOTE, type TakeoffLaunchReason,
} from "@/lib/takeoff/launch-request";
import { describeAffaireTakeoffPlanProgress, formatAffaireTakeoffZoneDate } from "@/lib/takeoff/affaire-takeoff-zone";
import { describePosteReadingBounds, type PosteReadingBoundsFacts } from "@/lib/takeoff/poste-reading-bounds-text";

const catalog = (locale: string) => {
  const dict = JSON.parse(readFileSync(path.resolve("public/locales/ui", `${locale}.json`), "utf8")) as Record<string, string>;
  return (key: string) => dict[key] ?? key;
};
const english = catalog("en");
const german = catalog("de");
const identity = (key: string) => key;

const pieces = [{ id: "p1", name: "Plan RDC.pdf" }, { id: "p2", name: "R+1 ; réseaux.pdf" }];
const refused: PosteReadingBoundsFacts = { ok: false, items: 300, plans: 16, readingCalls: 512, classifierCalls: 80, minutes: 570,
  maxRequestCalls: 400, maxPlanCalls: 32, maxPlanPages: 30 };

// Each reason as the affaire shows it, without the pieces it may name: in English, as the catalog says it. A reason
// written since the interface speaks French only has no catalog entry: it stays in French (below).
const FRENCH_ONLY_REASONS = ["CANCELED_BY_MEMBER"] as const;
const REASONS_IN_ENGLISH: Record<Exclude<TakeoffLaunchReason, (typeof FRENCH_ONLY_REASONS)[number]>, string> = {
  DOSSIER_EMPTY: "Add the tender documents to be able to choose the plans to analyse.",
  DOSSIER_PROCESSING: "The documents are being sorted. You will be able to choose the plans when confirming the brief.",
  DOSSIER_TO_REVIEW: "Check the documents in the file before confirming the brief and choosing the plans.",
  BRIEF_NOT_CONFIRMED: "Confirm the project brief. You will then be able to choose the plans to analyse.",
  NO_EXPLOITABLE_PLAN: "File confirmed without a usable plan: add a PDF plan so that the takeoff starts.",
  PLAN_COPY_MISSING: "Working copy missing or unreadable for a plan in the file. Make the document accessible or remove it from the file.",
  PREPARATION_NEEDS_REVIEW: "In the takeoff options, choose which version of the plans concerned to keep.",
  PLAN_SET_TOO_LARGE: "The plans exceed the limits of one analysis. Restrict them in the takeoff options.",
  OPERATOR_REQUIRED: "A quantity surveyor needs to take it on.",
  MANDATE_REQUIRED: "Confirming the file did not commit any ChatGPT package. A quantity surveyor can take it on.",
  LOCAL_RUNTIME_REQUIRED: "Open MergeOne on the connected Mac, then resume the request.",
  HOST_NOT_AUTHORISED: "This address cannot use the ChatGPT package. Open MergeOne on the connected Mac.",
  CHATGPT_NOT_CONNECTED: "ChatGPT package not connected. Connect it in My profile, then resume with your package.",
  CHATGPT_ACCESS_REVOKED: "ChatGPT connection expired or sharing revoked. Reconnect your package in My profile, then resume.",
  CHATGPT_MODEL_MISSING: "No ChatGPT model chosen. Choose one in My profile, then resume.",
  CHATGPT_SELECTION_CHANGED:
    "The ChatGPT account, model or effort has changed since the confirmation. Resume with your package to confirm these settings.",
  API_KEY_CONNECTION_CHANGED: "The payer’s OpenAI API key was replaced or removed. Resume with your own connection.",
  PAYER_NOT_ELIGIBLE:
    "The person who was to pay can no longer launch a takeoff on this project. A quantity surveyor can take it on.",
  EVALUATION_FAILED: "Checking the file failed several times. Resume the request to try again.",
  ADMISSION_LIMIT: "Too many ongoing or recent analyses on this package. The takeoff will start as soon as possible.",
  SOURCE_UNREADABLE: "A document in the file could not be read. Automatic retry.",
  ANOTHER_ANALYSIS_RUNNING: "Another analysis of the project is in progress.",
  TAKEOFF_DISABLED: "Takeoff is not enabled for this company.",
  ITEM_LIST_TO_PREPARE:
    "Validate the item list from the plans, choose the fallback template or prepare the DPGF in the takeoff details.",
  BUDGET_EXHAUSTED: "This analysis’s budget is used up. A new analysis is launched from the takeoff options.",
  SUPERSEDED: "Automatic takeoff replaced by a relaunch of the analysis: a new analysis is launched from the takeoff options.",
  STOPPED_BY_MEMBER:
    "Takeoff stopped at a quantity surveyor’s request: the plans already read remain available, the others were not read.",
};

// The other sentences, written by the servers in French, with the names and figures they carry.
const SENTENCES_IN_ENGLISH: Array<[string, string]> = [
  [describeTakeoffLaunchReason("PLAN_COPY_MISSING", pieces),
    "Working copy missing or unreadable for « Plan RDC.pdf », « R+1 ; réseaux.pdf ». Make the document accessible or remove it from the file."],
  [describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", pieces),
    "The plans « Plan RDC.pdf », « R+1 ; réseaux.pdf » exceed the limits of one analysis. Restrict them in the takeoff options."],
  [describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", [], { ...refused, items: 1, plans: 1, readingCalls: 1, classifierCalls: 0, minutes: 2 }),
    "The plans exceed the limits of a reading against the item list. Reading 1 item on 1 plan: 1 reading call, about 2 min on a Mac. "
    + "At most 400 reading calls per request, 32 per plan and 30 pages per plan: reduce the plans or pages to read."],
  [describeTakeoffLaunchReasonWithKey("CHATGPT_NOT_CONNECTED")!,
    "ChatGPT package not connected. Resume the request with the chosen AI source."],
  [describeTakeoffLaunchReasonWithKey("CHATGPT_SELECTION_CHANGED")!,
    "The ChatGPT account, model or effort has changed since the confirmation. Resume the request to confirm the settings shown."],
  [TAKEOFF_KEY_LIMIT_REACHED_NOTE,
    "A limit of this request paid with the OpenAI API key has been reached. The reason is shown on each plan."],
  [describePosteReadingBounds({ ...refused, ok: true, readingCalls: 1200 }),
    "Reading 300 items on 16 drawings: 1 200 reading calls and at most 80 for vector classification, about 9 h 30 on a Mac."],
  [sayTakeoffReason("readingBudgetLeft", { bounds: describePosteReadingBounds({ ...refused, ok: true, classifierCalls: 0, minutes: 60 }) }),
    "Reading 300 items on 16 drawings: 512 reading calls, about 1 h on a Mac. The budget left to this analysis no longer covers its "
    + "calls: relaunch it from the takeoff options."],
  [describeTakeoffRelaunchChoice({ withoutCopy: [{ name: "A.pdf", reason: "removed" }, { name: "B.pdf", reason: "copy_missing" }], remaining: [] }),
    "« A.pdf » is no longer among the project’s plans; « B.pdf » has no working copy for now (missing or unreadable): the analysis "
    + "cannot be relaunched as it was. The other plans can be read again."],
  [describeTakeoffRelaunchWithoutPlans([{ name: "A.pdf", reason: "removed" }]),
    "« A.pdf » is no longer among the project’s plans: this analysis can no longer be relaunched."],
  [describeTakeoffRelaunchWithoutPlans([{ name: "A.pdf", reason: "copy_missing" }]),
    "« A.pdf » has no working copy for now (missing or unreadable): the analysis relaunches when this plan has its copy again."],
  [describeTakeoffRelaunchWithoutPlans([{ name: "A.pdf", reason: "copy_missing" }, { name: "B ; C.pdf", reason: "copy_missing" }]),
    "« A.pdf », « B ; C.pdf » have no working copy for now (missing or unreadable): the analysis relaunches when these plans have "
    + "their copies again."],
  [sayTakeoffReason("relaunchRefreshPlans", { withoutCopy: describePlansWithoutCopy([{ name: "A.pdf", reason: "removed" },
    { name: "B.pdf", reason: "removed" }]) }),
  "« A.pdf », « B.pdf » are no longer among the project’s plans. Refresh the plans to relaunch."],
  // The affaire's takeoff card: a finished reading's next step and the request's facts.
  [sayTakeoffReason("readingGapsToReview"), "Some gaps need reviewing before sending to the estimate."],
  [sayTakeoffReason("readingQuantitiesToCheck"), "Check the proposed quantities before sending them to the estimate."],
  [describeAffaireTakeoffPlanProgress({ expected: 4, succeeded: 1 })!, "1 plan read out of 4"],
  [describeAffaireTakeoffPlanProgress({ expected: 1_200, succeeded: 3 })!, "3 plans read out of 1200"],
  [sayTakeoffReason("requestRecordedOn", { date: formatAffaireTakeoffZoneDate("2026-12-07T22:53:00Z", new Date("2026-12-08T00:00:00Z")) }),
    "Request recorded on 7 déc., 23:53"],
  [sayTakeoffReason("requestStartedOn", { date: formatAffaireTakeoffZoneDate("2025-08-15T08:05:00Z", new Date("2026-12-08T00:00:00Z")) }),
    "Started on 15 août 2025, 10:05"],
];

// Every sentence a reason is written in reaches a member reading another language in that language: the servers keep
// writing the French one, the screen finds the text it was written from.
describe("a takeoff reason in the member's language", () => {
  it.each(Object.entries(REASONS_IN_ENGLISH))("translates the reason %s", (reason, expected) => {
    const sentence = describeTakeoffLaunchReason(reason as TakeoffLaunchReason);
    expect(translateTakeoffReason(sentence, english)).toBe(expected);
    // French is the reference wording: said in French, the sentence is the server's, unchanged.
    expect(translateTakeoffReason(sentence, identity)).toBe(sentence);
  });

  it.each(FRENCH_ONLY_REASONS)("keeps the French-only reason %s as the server wrote it", (reason) => {
    const sentence = describeTakeoffLaunchReason(reason);
    expect(sentence).toBe("Lancement annulé avant son démarrage. Le métré se relance depuis ses options.");
    expect(translateTakeoffReason(sentence, english)).toBe(sentence);
  });

  it("names who canceled a launch, as the reader names them", () => {
    expect(describeTakeoffLaunchCancel("vous")).toBe("Lancement annulé par vous avant son démarrage. Le métré se relance depuis ses options.");
    expect(describeTakeoffLaunchCancel("Jeanne Martin")).toBe(
      "Lancement annulé par Jeanne Martin avant son démarrage. Le métré se relance depuis ses options.");
    expect(describeTakeoffLaunchCancel(null)).toBe(describeTakeoffLaunchReason("CANCELED_BY_MEMBER"));
    expect(describeTakeoffLaunchCancel("  ")).toBe(describeTakeoffLaunchReason("CANCELED_BY_MEMBER"));
  });

  it.each(SENTENCES_IN_ENGLISH)("translates « %s »", (sentence, expected) => {
    expect(translateTakeoffReason(sentence, english)).toBe(expected);
    expect(translateTakeoffReason(sentence, identity)).toBe(sentence);
  });

  it("translates the counts and limits a refused reading says", () => {
    expect(translateTakeoffReason(describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", pieces, refused), german)).toBe(
      "Die Pläne « Plan RDC.pdf », « R+1 ; réseaux.pdf » überschreiten die Grenzen eines Auslesens gegen die Positionsliste. "
      + "Auslesen von 300 Positionen (16 Zeichnungen): 512 Leseaufrufe und höchstens 80 zur Vektorklassifizierung, etwa 9 h 30 auf einem Mac. "
      + "Höchstens 400 Leseaufrufe pro Anfrage, 32 pro Plan und 30 Seiten pro Plan: Reduzieren Sie die zu lesenden Pläne oder Seiten.");
  });

  it("leaves any other text as written, even one that ends like a count or names no quoted piece", () => {
    for (const text of ["Impossible de lire les plans", "Analyse annulée.", "« 3 plans » n’est plus dans le dossier",
      "Copie de travail manquante ou illisible pour le plan RDC. Rendez la pièce accessible ou retirez-la du dossier.",
      "Les plans RDC dépassent les limites d’une analyse. Restreignez-les dans les options du métré."]) {
      expect(translateTakeoffReason(text, german)).toBe(text);
    }
  });

  it("returns a long crafted reading as written", () => {
    const crafted = `Lecture de ${"1 ".repeat(960)}postes sur 2 plans : 3 appels de lecture, environ`;
    expect(crafted.length).toBeLessThan(2_000);
    expect(translateTakeoffReason(crafted, german)).toBe(crafted);
    const longer = `${describePosteReadingBounds({ ...refused, ok: true })}${" ".repeat(2_000)}`;
    expect(translateTakeoffReason(longer, german)).toBe(longer);
  });

  it("keeps every placeholder of its texts in each catalog", () => {
    const locales = ["de", "en", "es", "hi", "it", "ja", "ko", "ms", "nl", "pl", "pt-BR", "ru", "ta", "vi", "zh-Hans"];
    for (const locale of locales) {
      const translate = catalog(locale);
      for (const { label } of Object.values(TAKEOFF_REASON_COPY)) {
        expect(translate(label).match(/\{\w+\}/g)?.sort(), `${locale}: ${label}`).toEqual(label.match(/\{\w+\}/g)?.sort());
      }
    }
  });
});
