import { describe, expect, it } from "vitest";

import { API_KEY_ERROR_CODES, ApiKeyError, apiKeyErrorMessage } from "@/lib/ai/access/api-key-errors";
import { CLAUDE_PRICES } from "@/lib/ai/access/claude-pricing";

// The fixed sentences of a member's key. Failure modes:
// - a sentence of the OpenAI key changed by the arrival of the Claude key;
// - a sentence about a Claude key that names OpenAI, or sends the member to its settings.

/** Codes that only a Claude key meets. */
const CLAUDE_ONLY = new Set<string>(["AI_KEY_RETENTION", "AI_KEY_WORKSPACE", "AI_KEY_CLAUDE_OFF"]);
const DETAIL = { ceiling: "1,00 $ US", bound: "2,00 $ US", cost: "3,00 $ US", retryAt: "2026-12-24T13:32:00.000Z" };

describe("the sentences of an OpenAI key", () => {
  it("stay word for word as they were", () => {
    const codes = API_KEY_ERROR_CODES.filter((code) => !CLAUDE_ONLY.has(code));
    const sentences = (detail?: typeof DETAIL) => Object.fromEntries(codes.map((code) => [code, apiKeyErrorMessage(code, detail)]));
    const plain = sentences();
    expect(plain).toEqual({
      AI_KEY_BUSY: "La clé est en cours de modification. Réessayez dans quelques instants.",
      AI_KEY_CEILING: "Cette analyse pourrait dépasser votre plafond. Réduisez la sélection ou choisissez un modèle moins coûteux.",
      AI_KEY_CEILING_EXCEEDED: "Dépassement du plafond : OpenAI a annoncé plus que prévu pour cet essai, au-delà de votre plafond. Les configurations suivantes n’ont pas été lancées ; vérifiez votre consommation OpenAI.",
      AI_KEY_CHANGED: "La clé attendue par cette demande a changé. Rechargez la page et vérifiez la clé sélectionnée.",
      AI_KEY_CHANGED_DURING_SAVE: "La clé a été remplacée ou retirée pendant la vérification de la nouvelle : rien n’a été enregistré. Rechargez la page et recommencez.",
      AI_KEY_COST_UNKNOWN: "Le coût de cet appel n’est pas connu : consommation à confirmer. Les configurations suivantes n’ont pas été lancées.",
      AI_KEY_COUNT_UNAVAILABLE: "OpenAI n’a pas pu compter l’entrée avant l’analyse : la dépense ne peut pas être plafonnée, rien n’a été généré. Réessayez plus tard.",
      AI_KEY_FORMAT: "Cette valeur ne ressemble pas à une clé API OpenAI : une clé commence par « sk- ». Copiez-la depuis la page des clés de votre projet OpenAI.",
      AI_KEY_KEYCHAIN_FAILED: "MergeOne ne peut pas accéder au stockage chiffré de votre profil. Réessayez ou contactez l’administrateur de cette installation.",
      AI_KEY_KEYCHAIN_LOCKED: "Déverrouillez le Trousseau de ce Mac, puis réessayez.",
      AI_KEY_KEYCHAIN_UNAVAILABLE: "Le stockage chiffré des profils est indisponible sur cette installation. Demandez à l’administrateur de vérifier sa configuration.",
      AI_KEY_LOCAL_ONLY: "La clé API personnelle est réservée aux installations locales de MergeOne.",
      AI_KEY_LOOPBACK_ONLY: "Pour protéger votre clé, ouvrez MergeOne à l’adresse 127.0.0.1 depuis la machine qui l’héberge ou utilisez son adresse HTTPS déclarée.",
      AI_KEY_MISSING: "Aucune clé API OpenAI n’est enregistrée dans votre profil local. Ajoutez-la dans Mon profil → Accès IA.",
      AI_KEY_MODELS_PERMISSION: "Cette clé ne permet pas de lister les modèles. Vérifiez ses permissions dans votre projet OpenAI.",
      AI_KEY_MODEL_FORBIDDEN: "Cette clé ne donne pas accès au modèle choisi. Choisissez un modèle disponible ou vérifiez ses autorisations.",
      AI_KEY_MODEL_NOT_OFFERED: "Ce modèle n’est pas proposé avec cette clé dans MergeOne. Choisissez un modèle de la liste.",
      AI_KEY_OUTPUT_LIMIT: "La réponse a atteint la taille maximale prévue avant d’être complète. Réduisez la zone ou l’effort.",
      AI_KEY_PAGE_STALE: "La clé API, les plafonds ou les réglages IA ont changé depuis l’ouverture de cette page. Rechargez la page avant de continuer.",
      AI_KEY_PRICE_UNKNOWN: "MergeOne ne connaît pas le tarif de ce modèle : la dépense ne peut pas être plafonnée. Choisissez un autre modèle.",
      AI_KEY_PROFILE_MISMATCH: "La clé enregistrée ne correspond plus à votre profil. Réenregistrez-la dans Mon profil → Accès IA.",
      AI_KEY_PROFILE_PROTECTION: "Ce profil utilise une autre protection. Rouvrez l’installation d’origine ou demandez à votre administrateur de vérifier sa configuration.",
      AI_KEY_PROFILE_REQUIRED: "L’ancienne clé API n’est plus utilisée. Saisissez votre clé dans le champ « Clé API OpenAI » de Mon profil → Accès IA, puis choisissez « Vérifier et enregistrer ».",
      AI_KEY_PROVIDER_FAILED: "OpenAI n’a pas terminé la demande. Réessayez plus tard.",
      AI_KEY_RATE_LIMITED: "OpenAI reçoit trop de demandes. Réessayez plus tard ; rien n’a été relancé automatiquement.",
      AI_KEY_REFUSED: "OpenAI a refusé cette clé. Remplacez-la dans Mon profil pour poursuivre.",
      AI_KEY_REQUEST_REJECTED: "OpenAI a refusé la demande (format, taille ou réglage du modèle). Vérifiez le modèle et l’effort choisis.",
      AI_KEY_RESERVATION_EXCEEDS: "OpenAI a annoncé un montant pour les configurations précédentes ; la suivante réserve jusqu’à sa borne, ce qui dépasserait votre plafond. Elle n’a pas été lancée.",
      AI_KEY_RESPONSE_LOST: "La réponse n’a pas été reçue. Cet appel a pu être facturé : consommation à confirmer. MergeOne ne l’a pas renvoyé.",
      AI_KEY_SPEND_LIMIT: "Votre compte API a atteint sa limite de dépense. Les résultats déjà obtenus sont conservés.",
      AI_KEY_UNEXPECTED: "La demande n’a pas abouti. Réessayez ; si cela persiste, relancez MergeOne.",
      AI_KEY_UNREACHABLE: "Cette installation de MergeOne ne parvient pas à joindre OpenAI. Aucun appel n’a été envoyé.",
    });
    // With the amounts and the time MergeOne computed, where a sentence shows them.
    expect(Object.fromEntries(Object.entries(sentences(DETAIL)).filter(([code, text]) => text !== plain[code]))).toEqual({
      AI_KEY_CEILING: "Cette analyse pourrait dépasser votre plafond de 1,00 $ US (borne prudente : 2,00 $ US). Réduisez la sélection ou choisissez un modèle moins coûteux.",
      AI_KEY_CEILING_EXCEEDED: "Dépassement du plafond : OpenAI a annoncé 3,00 $ US pour cet essai, au-delà de votre plafond de 1,00 $ US. Les configurations suivantes n’ont pas été lancées ; vérifiez votre consommation OpenAI.",
      AI_KEY_RATE_LIMITED: "OpenAI reçoit trop de demandes. Vous pourrez reprendre à 14 h 32.",
      AI_KEY_RESERVATION_EXCEEDS: "OpenAI a annoncé 3,00 $ US pour les configurations précédentes ; la suivante réserve jusqu’à 2,00 $ US, ce qui dépasserait votre plafond de 1,00 $ US. Elle n’a pas été lancée.",
    });
  });
});

describe("the sentences of a Claude key", () => {
  it("name Claude, never OpenAI", () => {
    for (const code of API_KEY_ERROR_CODES) expect(apiKeyErrorMessage(code, { ...DETAIL, provider: "claude" }), code).not.toContain("OpenAI");
  });

  it("say what the member can do in the Claude console", () => {
    const codes = ["AI_KEY_REFUSED", "AI_KEY_MISSING", "AI_KEY_MODEL_FORBIDDEN", "AI_KEY_WORKSPACE", "AI_KEY_RETENTION", "AI_KEY_SPEND_LIMIT",
      "AI_KEY_RATE_LIMITED", "AI_KEY_REQUEST_REJECTED", "AI_KEY_UNREACHABLE", "AI_KEY_RESPONSE_LOST", "AI_KEY_CLAUDE_OFF"] as const;
    expect(Object.fromEntries(codes.map((code) => [code, new ApiKeyError(code, { provider: "claude" }).message]))).toEqual({
      AI_KEY_REFUSED: "Claude a refusé cette clé. Remplacez-la dans Mon profil pour poursuivre.",
      AI_KEY_MISSING: "Aucune clé API Claude n’est enregistrée dans votre profil local. Ajoutez-la dans Mon profil → Accès IA.",
      AI_KEY_MODEL_FORBIDDEN: `Cette clé ne donne pas accès à ${CLAUDE_PRICES.name}. Vérifiez son espace de travail dans la console Claude.`,
      AI_KEY_WORKSPACE: "Cette clé vaut pour toute l’organisation. Créez une clé limitée à un espace de travail.",
      AI_KEY_RETENTION: "Ce modèle demande que votre compte Claude conserve les données 30 jours. Autorisez-le dans la console Claude, puis réessayez.",
      AI_KEY_SPEND_LIMIT: "Votre compte Claude n’a plus de crédit ou a atteint sa limite de dépense.",
      AI_KEY_RATE_LIMITED: "Claude reçoit trop de demandes. Réessayez plus tard ; rien n’a été relancé automatiquement.",
      AI_KEY_REQUEST_REJECTED: "La demande n’a pas été acceptée : son format ou sa taille ne convient pas à Claude. Rien n’a été facturé.",
      AI_KEY_UNREACHABLE: "Cette installation de MergeOne ne parvient pas à joindre Claude. Aucun appel n’a été envoyé.",
      AI_KEY_RESPONSE_LOST: "La réponse n’a pas été reçue. Cet appel a pu être facturé : consommation à confirmer. MergeOne ne l’a pas renvoyé.",
      AI_KEY_CLAUDE_OFF: "La clé Claude n’est pas ouverte pour votre entreprise.",
    });
  });
});
