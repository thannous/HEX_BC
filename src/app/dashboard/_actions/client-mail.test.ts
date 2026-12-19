import { beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  readClientMailPreparation: vi.fn(),
  readClientMailTemplates: vi.fn(),
  resetCompanyClientMailTemplates: vi.fn(),
  resetPersonalClientMailTemplates: vi.fn(),
  saveCompanyClientMailTemplates: vi.fn(),
  savePersonalClientMailTemplates: vi.fn(),
}));
vi.mock("@/lib/client-mail/server", () => server);

import { forbidden, internalError, unauthorized } from "@/lib/http/api-error";

import {
  readClientMailPreparationAction,
  readClientMailTemplatesAction,
  resetCompanyClientMailTemplatesAction,
  saveCompanyClientMailTemplatesAction,
  savePersonalClientMailTemplatesAction,
} from "./client-mail";

/**
 * Failure modes (TI-859): an action lets an unchecked input reach the domain (an id that is not one, a field the
 * database sets, an unknown tag), throws instead of answering a French message, or shows a server error's details.
 */

const VERSION = "30000000-0000-4000-8000-000000000001";
const NONE = { preliminary_subject: null, preliminary_body: null, quote_subject: null, quote_body: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("client mail actions", () => {
  it("reads the preparation of a version by its id only", async () => {
    server.readClientMailPreparation.mockResolvedValue({ version: { id: VERSION } });
    expect(await readClientMailPreparationAction({ versionId: VERSION })).toEqual({ ok: true, value: { version: { id: VERSION } } });
    expect(server.readClientMailPreparation).toHaveBeenCalledWith(VERSION);

    expect(await readClientMailPreparationAction({ versionId: "../autre" })).toEqual({ ok: false, message: "Version de devis invalide." });
    expect(await readClientMailPreparationAction({ versionId: VERSION, tenantId: "t" } as never)).toMatchObject({ ok: false });
    expect(server.readClientMailPreparation).toHaveBeenCalledTimes(1);
  });

  it("refuses in words a text that cannot be saved, before the domain", async () => {
    expect(await savePersonalClientMailTemplatesAction({ ...NONE, quote_body: "Marge : {marge}", signature: null })).toEqual({
      ok: false,
      message: "Le corps du message contient un champ inconnu : {marge}. Choisissez un champ de la liste ou retirez les accolades.",
    });
    expect(await savePersonalClientMailTemplatesAction({ ...NONE, signature: "x", user_id: "someone" })).toMatchObject({ ok: false });
    expect(await saveCompanyClientMailTemplatesAction({ ...NONE, quote_subject: "a\nb" })).toEqual({ ok: false, message: "L’objet tient sur une seule ligne." });
    expect(await saveCompanyClientMailTemplatesAction({ ...NONE, signature: "x" })).toMatchObject({ ok: false });
    expect(server.savePersonalClientMailTemplates).not.toHaveBeenCalled();
    expect(server.saveCompanyClientMailTemplates).not.toHaveBeenCalled();
  });

  it("passes the checked texts on, Windows line ends folded", async () => {
    server.savePersonalClientMailTemplates.mockImplementation(async (input) => ({ personal: input }));
    expect(await savePersonalClientMailTemplatesAction({ ...NONE, quote_body: "Bonjour,\r\n{signature}", signature: "Camille" }))
      .toEqual({ ok: true, value: { personal: { ...NONE, quote_body: "Bonjour,\n{signature}", signature: "Camille" } } });
  });

  it("answers a refusal in French, a session's end as such, and hides what a server error says", async () => {
    server.resetCompanyClientMailTemplates.mockRejectedValueOnce(forbidden("Seuls les administrateurs de l’entreprise modifient ses modèles de mail."));
    expect(await resetCompanyClientMailTemplatesAction())
      .toEqual({ ok: false, message: "Seuls les administrateurs de l’entreprise modifient ses modèles de mail." });

    server.readClientMailTemplates.mockRejectedValueOnce(unauthorized("Non authentifié."));
    expect(await readClientMailTemplatesAction()).toEqual({ ok: false, message: "Session expirée. Reconnectez-vous." });

    server.readClientMailTemplates.mockRejectedValueOnce(internalError("Les modèles de mail n’ont pas pu être lus."));
    expect(await readClientMailTemplatesAction()).toEqual({ ok: false, message: "Les modèles de mail n’ont pas pu être lus." });

    server.readClientMailTemplates.mockRejectedValueOnce(new Error("relation secrète introuvable"));
    expect(await readClientMailTemplatesAction()).toEqual({ ok: false, message: "L’opération a échoué. Réessayez." });
  });
});
