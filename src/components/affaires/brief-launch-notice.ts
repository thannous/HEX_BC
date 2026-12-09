import type { BriefPlanLaunchUnavailable, BriefPlanOption } from "@/lib/takeoff/brief-plan-choice";

/**
 * Why the affaire's takeoff zone does not open a launch with the brief: its state is not read yet, the dossier holds no
 * plan file, the automatic start is not activated, or an analysis of the affaire already runs.
 */
export type BriefLaunchHold = "unread" | "no_plan" | "not_activated" | "analysis_running";

/**
 * The zone's own reason, from what it read for the member who prepares (the preparation opens only for a member who may
 * operate, so no options there means no plan file); null when the zone opens the launch.
 */
export function briefLaunchHold(zone: { active: boolean; hasOptions: boolean; analysisRunning: boolean } | null): BriefLaunchHold | null {
  if (!zone) return "unread";
  if (!zone.hasOptions) return "no_plan";
  if (!zone.active) return "not_activated";
  return zone.analysisRunning ? "analysis_running" : null;
}

/**
 * The one line said above the preparation's steps while the launch with the brief is held, by its own cause: the brief,
 * the affaire's takeoff, the launch by plan, then the plans themselves. A launch that is not open never blames the plans.
 */
const NO_PLAN = "Aucun plan n’est actuellement disponible pour un lancement avec le brief.";

export function briefLaunchNotice(input: {
  canConfirm: boolean;
  choicesError: boolean;
  hold: BriefLaunchHold | null;
  unavailable: BriefPlanLaunchUnavailable | null;
  /** The dossier's plans as the server read them for this launch; undefined when it was not asked. */
  plans: ReadonlyArray<Pick<BriefPlanOption, "state">> | undefined;
}): string | null {
  if (!input.canConfirm) return "Le métré se lance une fois les quatre rubriques du brief validées.";
  if (input.choicesError) return "Les plans et la mention de paiement doivent être relus avant le lancement.";
  if (input.hold === "unread") return "L’état du métré de cette affaire n’est pas encore connu.";
  if (input.hold === "no_plan") return NO_PLAN;
  if (input.hold === "not_activated") return "Le démarrage automatique du métré n’est pas activé. Les plans du dossier ne sont pas en cause.";
  if (input.hold === "analysis_running") return "Une analyse de cette affaire est déjà en cours : attendez sa fin pour lancer le métré.";
  if (input.unavailable === "takeoff_disabled") return "Le métré n’est pas activé pour cette entreprise.";
  if (input.unavailable === "plan_launch_inactive") {
    return "Le lancement par plan est indisponible pour l’instant. Les plans du dossier ne sont pas en cause.";
  }
  const plans = input.plans ?? [];
  if (plans.some(({ state }) => state === "not_analysed" || state === "unverified")) return null;
  if (!plans.length) return NO_PLAN;
  return plans.every(({ state }) => state === "analysed")
    ? "Tous les plans du dossier ont déjà été lus : aucun n’est à lancer avec le brief."
    : "Les plans du dossier sont déjà lus ou en cours de lecture : aucun n’est à lancer avec le brief.";
}

const NAMED_PIECES = 3;

/**
 * The dossier's pieces still « À classer » (awaiting their launch): the brief's confirmation, with or without a launch, is
 * refused while one waits. Said before the gesture, by name, as every reader of the affaire sees them in its documents;
 * « classée » is both ways out of the wait there (« Classer les pièces », or a category chosen by hand).
 */
export function waitingPiecesNotice(names: readonly string[]): string | null {
  if (!names.length) return null;
  const quoted = names.slice(0, NAMED_PIECES).map((name) => `« ${name} »`).join(", ");
  if (names.length === 1) {
    return `${quoted} est encore à classer dans le dossier. Le brief ne se confirme pas et le métré ne se lance pas tant que cette pièce n’est pas classée ou retirée.`;
  }
  const others = names.length - NAMED_PIECES;
  const rest = others > 0 ? ` et ${others} ${others > 1 ? "autres" : "autre"}` : "";
  return `${names.length} pièces sont encore à classer dans le dossier : ${quoted}${rest}. Le brief ne se confirme pas et le métré ne se lance pas tant qu’elles ne sont pas classées ou retirées.`;
}
