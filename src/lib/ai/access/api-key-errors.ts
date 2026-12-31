import { CLAUDE_PRICES } from "@/lib/ai/access/claude-pricing";

// The closed set of failures of a personal API key (spec « Si la clé cesse de
// fonctionner »). Only these codes and their fixed French messages cross a
// boundary: response, log, audit, error report, lab run, test trace. A
// provider's body, headers, URL or raw error never becomes one of them: the
// adapter reads only an HTTP status and a short allowlisted `error.code`.

export const API_KEY_ERROR_CODES = [
  "AI_KEY_REFUSED",
  "AI_KEY_MODEL_FORBIDDEN",
  "AI_KEY_SPEND_LIMIT",
  "AI_KEY_RATE_LIMITED",
  "AI_KEY_CEILING",
  "AI_KEY_CEILING_EXCEEDED",
  "AI_KEY_RESERVATION_EXCEEDS",
  "AI_KEY_COST_UNKNOWN",
  "AI_KEY_COUNT_UNAVAILABLE",
  "AI_KEY_PRICE_UNKNOWN",
  "AI_KEY_RESPONSE_LOST",
  "AI_KEY_UNREACHABLE",
  "AI_KEY_REQUEST_REJECTED",
  "AI_KEY_PROVIDER_FAILED",
  "AI_KEY_OUTPUT_LIMIT",
  "AI_KEY_MISSING",
  "AI_KEY_FORMAT",
  "AI_KEY_KEYCHAIN_LOCKED",
  "AI_KEY_KEYCHAIN_UNAVAILABLE",
  "AI_KEY_KEYCHAIN_FAILED",
  "AI_KEY_PROFILE_PROTECTION",
  "AI_KEY_PROFILE_REQUIRED",
  "AI_KEY_PROFILE_MISMATCH",
  "AI_KEY_MODEL_NOT_OFFERED",
  "AI_KEY_MODELS_PERMISSION",
  "AI_KEY_CHANGED",
  "AI_KEY_CHANGED_DURING_SAVE",
  "AI_KEY_PAGE_STALE",
  "AI_KEY_BUSY",
  "AI_KEY_LOCAL_ONLY",
  "AI_KEY_LOOPBACK_ONLY",
  "AI_KEY_UNEXPECTED",
  // Claude only.
  "AI_KEY_RETENTION",
  "AI_KEY_WORKSPACE",
  "AI_KEY_CLAUDE_OFF",
] as const;
export type ApiKeyErrorCode = (typeof API_KEY_ERROR_CODES)[number];

/** The network codes of a failure to connect: the request never left this machine, and nothing was billed. */
export const NOT_SENT_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

/** Whose key: OpenAI's unless a caller says otherwise. */
export type ApiKeyProvider = "openai" | "claude";

/** Values MergeOne computed itself, never provider text. */
export type ApiKeyErrorDetail = { ceiling?: string; bound?: string; cost?: string };

const timeFormat = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

/** « 14 h 32 », Paris time. */
export function frenchClockTime(iso: string) {
  const parts = timeFormat.formatToParts(new Date(iso));
  const hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  return `${Number(hour)} h ${minute}`;
}

/** What a Claude key says otherwise; its other sentences are those below, with its own name. */
const CLAUDE_SENTENCES: Partial<Record<ApiKeyErrorCode, string>> = {
  AI_KEY_FORMAT: "Cette valeur ne ressemble pas à une clé API Claude : une clé commence par « sk-ant- ». Une clé d’administration ne convient pas.",
  AI_KEY_MISSING: "Aucune clé API Claude n’est enregistrée dans votre profil local. Ajoutez-la dans Mon profil → Accès IA.",
  AI_KEY_MODEL_FORBIDDEN: `Cette clé ne donne pas accès à ${CLAUDE_PRICES.name}. Vérifiez son espace de travail dans la console Claude.`,
  AI_KEY_SPEND_LIMIT: "Votre compte Claude n’a plus de crédit ou a atteint sa limite de dépense.",
  // Also said of a request MergeOne refused to send. No model nor effort to choose here.
  AI_KEY_REQUEST_REJECTED: "La demande n’a pas été acceptée : son format ou sa taille ne convient pas à Claude. Rien n’a été facturé.",
};

type MessageDetail = ApiKeyErrorDetail & { retryAt?: string | null };

export function apiKeyErrorMessage(code: ApiKeyErrorCode, { provider = "openai", ...detail }: MessageDetail & { provider?: ApiKeyProvider } = {}): string {
  if (provider === "openai") return sentenceOf(code, detail);
  return CLAUDE_SENTENCES[code] ?? sentenceOf(code, detail).replaceAll("OpenAI", "Claude");
}

function sentenceOf(code: ApiKeyErrorCode, detail: MessageDetail): string {
  switch (code) {
    case "AI_KEY_REFUSED":
      return "OpenAI a refusé cette clé. Remplacez-la dans Mon profil pour poursuivre.";
    case "AI_KEY_MODEL_FORBIDDEN":
      return "Cette clé ne donne pas accès au modèle choisi. Choisissez un modèle disponible ou vérifiez ses autorisations.";
    case "AI_KEY_SPEND_LIMIT":
      return "Votre compte API a atteint sa limite de dépense. Les résultats déjà obtenus sont conservés.";
    case "AI_KEY_RATE_LIMITED":
      return detail.retryAt
        ? `OpenAI reçoit trop de demandes. Vous pourrez reprendre à ${frenchClockTime(detail.retryAt)}.`
        : "OpenAI reçoit trop de demandes. Réessayez plus tard ; rien n’a été relancé automatiquement.";
    case "AI_KEY_CEILING":
      return `Cette analyse pourrait dépasser votre plafond${detail.ceiling ? " de " + detail.ceiling : ""}${detail.bound ? ` (borne prudente : ${detail.bound})` : ""}. Réduisez la sélection ou choisissez un modèle moins coûteux.`;
    case "AI_KEY_CEILING_EXCEEDED":
      return `Dépassement du plafond : OpenAI a annoncé ${detail.cost ?? "plus que prévu"} pour cet essai, au-delà de votre plafond${detail.ceiling ? " de " + detail.ceiling : ""}. Les configurations suivantes n’ont pas été lancées ; vérifiez votre consommation OpenAI.`;
    case "AI_KEY_RESERVATION_EXCEEDS":
      return `OpenAI a annoncé ${detail.cost ?? "un montant"} pour les configurations précédentes ; la suivante réserve jusqu’à ${detail.bound ?? "sa borne"}, ce qui dépasserait votre plafond${detail.ceiling ? " de " + detail.ceiling : ""}. Elle n’a pas été lancée.`;
    case "AI_KEY_COST_UNKNOWN":
      return "Le coût de cet appel n’est pas connu : consommation à confirmer. Les configurations suivantes n’ont pas été lancées.";
    case "AI_KEY_COUNT_UNAVAILABLE":
      return "OpenAI n’a pas pu compter l’entrée avant l’analyse : la dépense ne peut pas être plafonnée, rien n’a été généré. Réessayez plus tard.";
    case "AI_KEY_PRICE_UNKNOWN":
      return "MergeOne ne connaît pas le tarif de ce modèle : la dépense ne peut pas être plafonnée. Choisissez un autre modèle.";
    case "AI_KEY_RESPONSE_LOST":
      return "La réponse n’a pas été reçue. Cet appel a pu être facturé : consommation à confirmer. MergeOne ne l’a pas renvoyé.";
    case "AI_KEY_UNREACHABLE":
      return "Cette installation de MergeOne ne parvient pas à joindre OpenAI. Aucun appel n’a été envoyé.";
    case "AI_KEY_REQUEST_REJECTED":
      return "OpenAI a refusé la demande (format, taille ou réglage du modèle). Vérifiez le modèle et l’effort choisis.";
    case "AI_KEY_PROVIDER_FAILED":
      return "OpenAI n’a pas terminé la demande. Réessayez plus tard.";
    case "AI_KEY_OUTPUT_LIMIT":
      return "La réponse a atteint la taille maximale prévue avant d’être complète. Réduisez la zone ou l’effort.";
    case "AI_KEY_MISSING":
      return "Aucune clé API OpenAI n’est enregistrée dans votre profil local. Ajoutez-la dans Mon profil → Accès IA.";
    case "AI_KEY_FORMAT":
      return "Cette valeur ne ressemble pas à une clé API OpenAI : une clé commence par « sk- ». Copiez-la depuis la page des clés de votre projet OpenAI.";
    case "AI_KEY_KEYCHAIN_LOCKED":
      return "Déverrouillez le Trousseau de ce Mac, puis réessayez.";
    case "AI_KEY_KEYCHAIN_UNAVAILABLE":
      return "Le stockage chiffré des profils est indisponible sur cette installation. Demandez à l’administrateur de vérifier sa configuration.";
    case "AI_KEY_KEYCHAIN_FAILED":
      return "MergeOne ne peut pas accéder au stockage chiffré de votre profil. Réessayez ou contactez l’administrateur de cette installation.";
    case "AI_KEY_MODELS_PERMISSION":
      return "Cette clé ne permet pas de lister les modèles. Vérifiez ses permissions dans votre projet OpenAI.";
    case "AI_KEY_MODEL_NOT_OFFERED":
      return "Ce modèle n’est pas proposé avec cette clé dans MergeOne. Choisissez un modèle de la liste.";
    case "AI_KEY_PROFILE_PROTECTION":
      return "Ce profil utilise une autre protection. Rouvrez l’installation d’origine ou demandez à votre administrateur de vérifier sa configuration.";
    case "AI_KEY_PROFILE_REQUIRED":
      return "L’ancienne clé API n’est plus utilisée. Saisissez votre clé dans le champ « Clé API OpenAI » de Mon profil → Accès IA, puis choisissez « Vérifier et enregistrer ».";
    case "AI_KEY_PROFILE_MISMATCH":
      return "La clé enregistrée ne correspond plus à votre profil. Réenregistrez-la dans Mon profil → Accès IA.";
    case "AI_KEY_CHANGED":
      return "La clé attendue par cette demande a changé. Rechargez la page et vérifiez la clé sélectionnée.";
    case "AI_KEY_CHANGED_DURING_SAVE":
      return "La clé a été remplacée ou retirée pendant la vérification de la nouvelle : rien n’a été enregistré. Rechargez la page et recommencez.";
    case "AI_KEY_PAGE_STALE":
      return "La clé API, les plafonds ou les réglages IA ont changé depuis l’ouverture de cette page. Rechargez la page avant de continuer.";
    case "AI_KEY_BUSY":
      return "La clé est en cours de modification. Réessayez dans quelques instants.";
    case "AI_KEY_LOCAL_ONLY":
      return "La clé API personnelle est réservée aux installations locales de MergeOne.";
    case "AI_KEY_LOOPBACK_ONLY":
      return "Pour protéger votre clé, ouvrez MergeOne à l’adresse 127.0.0.1 depuis la machine qui l’héberge ou utilisez son adresse HTTPS déclarée.";
    case "AI_KEY_UNEXPECTED":
      return "La demande n'a pas abouti. Réessayez ; si cela persiste, relancez MergeOne.";
    case "AI_KEY_RETENTION":
      return "Ce modèle demande que votre compte Claude conserve les données 30 jours. Autorisez-le dans la console Claude, puis réessayez.";
    case "AI_KEY_WORKSPACE":
      return "Cette clé vaut pour toute l’organisation. Créez une clé limitée à un espace de travail.";
    case "AI_KEY_CLAUDE_OFF":
      return "La clé Claude n’est pas ouverte pour votre entreprise.";
  }
}

/** Tokens a failed call still consumed: a response the schema rejected, or one cut at its output limit, is billed. */
export type ApiKeyCallUsage = {
  /** All input tokens, including those read from (cachedInput) and written to (cacheWrite) the prompt cache. */
  input: number; cachedInput: number; cacheWrite: number;
  /** Part of cacheWrite kept 12 hours (the rest 30 minutes). */
  cacheWrite12h: number;
  /** All output tokens, including reasoning. */
  output: number; reasoning: number; total: number;
};

/**
 * A key failure. Its message is always the fixed one of its code; it carries no
 * cause, so neither a stack nor an error report can reach provider text.
 */
export class ApiKeyError extends Error {
  readonly code: ApiKeyErrorCode;
  readonly provider: ApiKeyProvider;
  readonly providerStatus: number | null;
  readonly requestId: string | null;
  readonly retryAt: string | null;
  readonly usage: ApiKeyCallUsage | null;
  readonly model: string | null;
  /** The tier OpenAI served a billed failure with: its usage is priced only on Standard. */
  readonly serviceTier: string | null;
  /** Zero for a confirmed rejection, null when billing could not be verified. */
  readonly costNanoUsd: number | null;

  constructor(code: ApiKeyErrorCode, options: {
    providerStatus?: number | null; requestId?: string | null; retryAt?: string | null; detail?: ApiKeyErrorDetail;
    usage?: ApiKeyCallUsage | null; model?: string | null; serviceTier?: string | null; costNanoUsd?: number | null;
    provider?: ApiKeyProvider;
  } = {}) {
    super(apiKeyErrorMessage(code, { ...options.detail, retryAt: options.retryAt ?? null, provider: options.provider }));
    this.name = "ApiKeyError";
    this.code = code;
    this.provider = options.provider ?? "openai";
    this.providerStatus = options.providerStatus ?? null;
    this.requestId = options.requestId ?? null;
    this.retryAt = options.retryAt ?? null;
    this.usage = options.usage ?? null;
    this.model = options.model ?? null;
    this.serviceTier = options.serviceTier ?? null;
    this.costNanoUsd = options.costNanoUsd ?? null;
  }

  /** Every boundary serializes these fields only. */
  toJSON() {
    return { name: this.name, code: this.code, message: this.message, providerStatus: this.providerStatus, requestId: this.requestId };
  }
}

export function isApiKeyError(error: unknown): error is ApiKeyError {
  return error instanceof ApiKeyError;
}
