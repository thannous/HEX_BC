import { buildAffaireTakeoffZone, type AffaireTakeoffZoneInput } from "@/lib/takeoff/affaire-takeoff-zone";

/**
 * One ink per page: the visible section's own next step is the ink, and the hub's version bar steps back to outline
 * whenever the « Chiffrage » section carries one. That section's steps are the métré zone's (its gesture, else its first
 * review, as the zone itself inks them) and, before any version, the version history's « Démarrer ».
 *
 * The zone is read as the page was served: a review that appears in the zone between two refreshes of the page is
 * counted at the next one.
 */
export function affaireEstimateSectionHasInk({ zone, versionsCount, timelineShown }: Readonly<{
  /** The métré zone's input when the section shows the zone, else null. */
  zone: AffaireTakeoffZoneInput | null;
  versionsCount: number;
  /** The version history is rendered in the section (not a fresh start, its panel read). */
  timelineShown: boolean;
}>): boolean {
  if (versionsCount === 0 && timelineShown) return true;
  const model = zone ? buildAffaireTakeoffZone(zone) : null;
  return Boolean(model && (model.gesture || model.reviews.length > 0));
}
