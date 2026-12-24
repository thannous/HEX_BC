import { expect, it } from "vitest";
import { accepted, answerRefusal } from "./action-refusal";
import { conflict, internalError, unauthorized } from "./api-error";
import { userErrorMessage } from "./user-error-message";

it("answers an expected refusal and still throws an unexpected error", async () => {
  await expect(answerRefusal(async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  await expect(answerRefusal(async () => { throw conflict("Le brief a changé."); }))
    .resolves.toEqual({ ok: false, message: "Le brief a changé." });
  await expect(answerRefusal(async () => { throw internalError("Lecture impossible."); })).rejects.toThrow("Lecture impossible.");
  await expect(answerRefusal(async () => { throw new Error("connect ECONNREFUSED"); })).rejects.toThrow("ECONNREFUSED");
});

it("says in French that the session ended, whatever text the 401 carries", async () => {
  await expect(answerRefusal(async () => { throw unauthorized(); }))
    .resolves.toEqual({ ok: false, message: "Session expirée. Reconnectez-vous." });
});

it("gives the refusal's own text to the screen, and never the one React puts in its place", () => {
  expect(accepted({ ok: true, id: 1 })).toEqual({ ok: true, id: 1 });
  expect(accepted(undefined)).toBeUndefined();
  expect(() => accepted({ ok: false, message: "Le brief a changé." })).toThrow("Le brief a changé.");
  expect(userErrorMessage(new Error("Le brief a changé."), "Enregistrement impossible.")).toBe("Le brief a changé.");
  const masked = Object.assign(new Error("Minified React error #441"), { digest: "123" });
  expect(userErrorMessage(masked, "Enregistrement impossible.")).toBe("Enregistrement impossible.");
});
