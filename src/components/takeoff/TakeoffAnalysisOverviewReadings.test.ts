import { describe, expect, it } from "vitest";

import { fixtureRequest } from "@/lib/takeoff/request-activity.test-fixtures";

import { takeoffReadings } from "./TakeoffAnalysisOverviewReadings";

const reading = (overrides: Parameters<typeof fixtureRequest>[2]) =>
  takeoffReadings({ current: fixtureRequest(null, [], overrides), history: [], standaloneJobs: [] })[0];

describe("takeoffReadings, a request that waits", () => {
  const reason = { code: "CHATGPT_NOT_CONNECTED", message: "Forfait ChatGPT non connecté." };

  it("holds the gesture of a request left to a member, and nothing for one that starts by itself", () => {
    for (const kind of ["take_on", "resume", "open_mac"] as const) {
      const action = { kind, label: kind === "open_mac" ? null : "Geste fictif", mandateRevision: 3 };
      expect(reading({ reason, action }).held).toEqual({ reason, action });
    }
    for (const kind of ["wait", "none"] as const) {
      expect(reading({ reason, action: { kind, label: null, mandateRevision: 3 } }).held).toBeUndefined();
    }
    expect(reading({ reason }).held).toBeUndefined();
  });

  // The card's « why it waits » is read with the reading's settings: they are read again when the request changes state or
  // reason without being admitted (a gesture taken, a gesture that ends on another reason).
  it("asks for its settings again when its state or its reason changes before any admission", () => {
    const blocked = reading({ state: "blocked", reason }).settingsRevision;
    expect(reading({ state: "blocked", reason }).settingsRevision).toBe(blocked);
    expect(reading({ state: "evaluating", reason: null }).settingsRevision).not.toBe(blocked);
    expect(reading({ state: "blocked", reason: { code: "CHATGPT_MODEL_MISSING", message: "Autre raison fictive." } }).settingsRevision).not.toBe(blocked);
  });
});

describe("takeoffReadings, a plan opened by hand", () => {
  it("is a hand measure, never a reading that ended: no progress, its own order and state", () => {
    const hand = reading({ intent: "hand_measure", state: "closed", outcome: "success" });
    expect(hand.hand).toBe(true);
    expect(hand.order).toBe("Mesure à la main");
    expect(hand.status).toBe("Ouverte à la mesure à la main");
    expect(hand.progress).toBeNull();
    expect(reading({ state: "closed", outcome: "success" }).hand).toBeUndefined();
  });
});
