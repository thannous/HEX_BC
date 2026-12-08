import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { TAKEOFF_REASON_COPY, translateTakeoffReason } from "@/lib/takeoff/launch-reason-copy";
import {
  describeTakeoffLaunchReason, describeTakeoffLaunchReasonWithKey, describeTakeoffRelaunchChoice, describeTakeoffRelaunchWithoutPlans,
  TAKEOFF_KEY_LIMIT_REACHED_NOTE, TAKEOFF_LAUNCH_CLOSURE_REASONS, TAKEOFF_LAUNCH_DOSSIER_REASONS, TAKEOFF_LAUNCH_MANDATE_REASONS,
  TAKEOFF_LAUNCH_TRANSIENT_REASONS,
} from "@/lib/takeoff/launch-request";
import { describePosteReadingBounds, type PosteReadingBoundsFacts } from "@/lib/takeoff/poste-reading-bounds-text";

const catalog = (locale: string) => {
  const dict = JSON.parse(readFileSync(path.resolve("public/locales/ui", `${locale}.json`), "utf8")) as Record<string, string>;
  return (key: string) => dict[key] ?? key;
};
const english = catalog("en");
const german = catalog("de");

const REASONS = [...TAKEOFF_LAUNCH_DOSSIER_REASONS, ...TAKEOFF_LAUNCH_MANDATE_REASONS, ...TAKEOFF_LAUNCH_TRANSIENT_REASONS,
  ...TAKEOFF_LAUNCH_CLOSURE_REASONS];
const pieces = [{ id: "p1", name: "Plan RDC.pdf" }, { id: "p2", name: "R+1 ; réseaux.pdf" }];
const refused: PosteReadingBoundsFacts = { ok: false, items: 300, plans: 16, readingCalls: 512, classifierCalls: 80, minutes: 570,
  maxRequestCalls: 400, maxPlanCalls: 32, maxPlanPages: 30 };

// Every sentence a reason is written in reaches a member reading another language in that language: the servers keep
// writing the French one, the screen finds the text it was written from.
describe("a takeoff reason in the member's language", () => {
  const sentences = [
    ...REASONS.map((reason) => describeTakeoffLaunchReason(reason)),
    describeTakeoffLaunchReason("PLAN_COPY_MISSING", pieces),
    describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", pieces),
    describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", pieces, refused),
    describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", [], { ...refused, items: 1, plans: 1, readingCalls: 1, classifierCalls: 0 }),
    describeTakeoffLaunchReasonWithKey("CHATGPT_NOT_CONNECTED")!,
    describeTakeoffLaunchReasonWithKey("CHATGPT_SELECTION_CHANGED")!,
    TAKEOFF_KEY_LIMIT_REACHED_NOTE,
    describePosteReadingBounds({ ...refused, ok: true }),
    describeTakeoffRelaunchChoice({ withoutCopy: [{ name: "A.pdf", reason: "removed" }, { name: "B.pdf", reason: "copy_missing" }], remaining: [] }),
    describeTakeoffRelaunchWithoutPlans([{ name: "A.pdf", reason: "removed" }]),
    describeTakeoffRelaunchWithoutPlans([{ name: "A.pdf", reason: "copy_missing" }, { name: "B.pdf", reason: "copy_missing" }]),
  ];

  it.each(sentences)("translates « %s »", (sentence) => {
    const translated = translateTakeoffReason(sentence, english);
    expect(translated).not.toBe(sentence);
    expect(translated).not.toMatch(/\{\w+\}/);
    // French is the reference wording: said in French, the sentence is the server's, unchanged.
    expect(translateTakeoffReason(sentence, (key) => key)).toBe(sentence);
  });

  it("inserts the documents' names as written, never translated", () => {
    expect(translateTakeoffReason(describeTakeoffLaunchReason("PLAN_COPY_MISSING", pieces), english)).toBe(
      "Working copy missing or unreadable for « Plan RDC.pdf », « R+1 ; réseaux.pdf ». Make the document accessible or remove it from the file.");
  });

  it("translates the counts and limits a refused reading says", () => {
    expect(translateTakeoffReason(describeTakeoffLaunchReason("PLAN_SET_TOO_LARGE", pieces, refused), german)).toBe(
      "Die Pläne « Plan RDC.pdf », « R+1 ; réseaux.pdf » überschreiten die Grenzen eines Auslesens gegen die Positionsliste. "
      + "Auslesen von 300 Positionen (16 Pläne): 512 Leseaufrufe und höchstens 80 zur Vektorklassifizierung, etwa 9 h 30 auf einem Mac. "
      + "Höchstens 400 Leseaufrufe pro Anfrage, 32 pro Plan und 30 Seiten pro Plan: Reduzieren Sie die zu lesenden Pläne oder Seiten.");
    expect(translateTakeoffReason(describeTakeoffRelaunchWithoutPlans([{ name: "A.pdf", reason: "copy_missing" }]), english)).toBe(
      "« A.pdf » has no working copy for now (missing or unreadable): the analysis relaunches when this plan has its copy again.");
  });

  it("leaves any other text as written, even one that ends like a count", () => {
    for (const text of ["Impossible de lire les plans", "Analyse annulée.", "« 3 plans » n’est plus dans le dossier"]) {
      expect(translateTakeoffReason(text, german)).toBe(text);
    }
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
