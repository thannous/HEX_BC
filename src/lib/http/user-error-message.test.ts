import { describe, expect, it } from "vitest";

import { CONNECTION_LOST_MESSAGE, OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "./user-error-message";

const FALLBACK = "Enregistrement impossible.";

describe("userErrorMessage", () => {
  it("uses simple punctuation for the displayed error without changing the source", () => {
    const source = new Error("L’envoi a échoué · Réseau indisponible — Réessayez.");
    expect(userErrorMessage(source, FALLBACK)).toBe("L'envoi a échoué, Réseau indisponible - Réessayez.");
    expect(source.message).toBe("L’envoi a échoué · Réseau indisponible — Réessayez.");
  });

  it.each([
    new TypeError("Failed to fetch"),
    new TypeError("Load failed"),
    new TypeError("NetworkError when attempting to fetch resource."),
    { message: "TypeError: Failed to fetch", code: "" },
  ])("says the connection was lost: %o", (cause) => {
    expect(userErrorMessage(cause, FALLBACK)).toBe(CONNECTION_LOST_MESSAGE);
  });

  it.each([
    "Le brief a changé.",
    "Conflit de version.",
    "Poste illisible.",
    "Taux horaire invalide : deux décimales au plus.",
    "Le lot « The Place and Co » est déjà archivé.",
  ])("keeps a message written for the person: %s", (message) => {
    expect(userErrorMessage(new Error(message), FALLBACK)).toBe(message);
    expect(userErrorMessage(new RangeError(message), FALLBACK)).toBe(message);
  });

  it.each([
    new Error("Internal Server Error"),
    new Error(""),
    new TypeError("Cannot read properties of undefined (reading 'id')"),
    new DOMException("The operation was aborted.", "AbortError"),
    new SyntaxError("Unexpected token 'E', \"Erreur de lecture\" is not valid JSON"),
    new Error('[{"code":"invalid_type","message":"Requis"}]'),
    { message: 'duplicate key value violates unique constraint "sites_nom_de_la_page_key"', code: "23505" },
    Object.assign(new Error("Le brief a changé."), { digest: "123" }),
    "Failed to fetch",
    null,
    undefined,
  ])("gives the sentence of the action for anything else: %o", (cause) => {
    expect(userErrorMessage(cause, FALLBACK)).toBe(FALLBACK);
  });

  it("asks to check before starting again when the lost answer was a creation's", () => {
    expect(userErrorMessage(new TypeError("Failed to fetch"), FALLBACK, OUTCOME_UNKNOWN_MESSAGE)).toBe(OUTCOME_UNKNOWN_MESSAGE);
    expect(userErrorMessage(new Error("Conflit de version."), FALLBACK, OUTCOME_UNKNOWN_MESSAGE)).toBe("Conflit de version.");
  });
});
