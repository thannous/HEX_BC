import { describeTakeoffLaunchReason, describeTakeoffLaunchReasonWithKey, type TakeoffLaunchReason } from "./launch-request";

// These fragments point to the individual PageSection headings under « Accès IA ».
const links = {
  CHATGPT_NOT_CONNECTED: { href: "/dashboard/profile#section-abonnement-chatgpt", label: "Connecter mon forfait" },
  CHATGPT_ACCESS_REVOKED: { href: "/dashboard/profile#section-abonnement-chatgpt", label: "Reconnecter mon forfait" },
  CHATGPT_MODEL_MISSING: { href: "/dashboard/profile#section-reglages-ia-par-defaut", label: "Choisir un modèle" },
  CHATGPT_SELECTION_CHANGED: { href: "/dashboard/profile#section-reglages-ia-par-defaut", label: "Vérifier mes réglages IA" },
  API_KEY_CONNECTION_CHANGED: { href: "/dashboard/profile#section-cle-api", label: "Vérifier ma clé API" },
} satisfies Partial<Record<TakeoffLaunchReason, { href: string; label: string }>>;

export function launchProfileAction(code?: string | null) {
  return code && Object.hasOwn(links, code) ? links[code as keyof typeof links] : null;
}

/** Preserve specific messages from the request, but never ask a key user to repair the plan. */
export function waitingMessage({ code, message }: { code?: string; message: string }, viaKey: boolean) {
  if (!viaKey) return message;
  if (code === "CHATGPT_ACCESS_REVOKED" && message === describeTakeoffLaunchReason(code)) {
    return "Connexion ChatGPT expirée ou partage révoqué. Reprenez la demande avec la source IA choisie.";
  }
  if (code === "CHATGPT_MODEL_MISSING" && message === describeTakeoffLaunchReason(code)) {
    return "Aucun modèle ChatGPT choisi. Reprenez la demande avec la source IA choisie.";
  }
  return describeTakeoffLaunchReasonWithKey(code) ?? message;
}

/** A failed resume can report a new reason before the request changes. The action sends the catalogue text. */
export function launchProfileError(message: string) {
  return (Object.keys(links) as Array<keyof typeof links>).find(code => describeTakeoffLaunchReason(code) === message);
}
