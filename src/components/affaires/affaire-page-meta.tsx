import { Fragment, type ComponentProps, type ReactNode } from "react";

import { UiText } from "@/components/i18n/ui-copy";
import { JourneyPageHead, type JourneyTrailItem } from "@/components/journey/JourneyPage";
import { affaireSectionHref } from "@/lib/affaires/sections";

import { AffairePagesSections } from "./affaire-page-navigation";

// The affaire's name is said once per screen, always in the page's head: in its trail, leading back to the overview,
// or as the overview's own title.

/** « a · b · c »: the facts that are known, in order, one muted line; null when none is. */
export function factsLine(facts: readonly ReactNode[]): ReactNode {
  const known = facts.filter((fact) => fact !== null && fact !== undefined && fact !== false && fact !== "");
  if (known.length === 0) return null;
  return known.map((fact, index) => <Fragment key={index}>{index > 0 ? " · " : null}{fact}</Fragment>);
}

/**
 * The head of every affaire page, the same frame everywhere (the hub's overview and sections, Plans, Métrés, Achats,
 * Prix, the reviews): « Affaires » / the affaire / the page, the page's h1 ending the trail (on the overview the
 * affaire's name is the h1), then the page's tag, context and actions, its one muted line, and the affaire's sections
 * directly under it where the shell does not show them (under 64rem).
 */
export function AffairePageHead({ projectId, projectName, title, parents = [], sections, ...head }: Readonly<{
  projectId: string;
  /** Null while it is not known: the trail then goes from the affaires to the page. */
  projectName: string | null;
  /** The page's name (a literal the build translates, or a word given translated); left out on the overview, whose
   *  title is the affaire's name. */
  title?: ReactNode;
  /** The pages between the affaire and this one (« Métrés » above a review). */
  parents?: readonly JourneyTrailItem[];
  /** The hub's own row of sections (with its section switch); elsewhere the affaire pages' row. */
  sections?: ReactNode;
}> & Omit<ComponentProps<typeof JourneyPageHead>, "trail" | "title" | "below">) {
  const affaires: JourneyTrailItem = { label: <UiText value="Affaires" />, href: "/dashboard/affaires" };
  const overview = title === undefined;
  const trail = overview || !projectName ? [affaires, ...parents]
    : [affaires, { label: projectName, href: affaireSectionHref(projectId, "overview") }, ...parents];
  return (
    <JourneyPageHead trail={trail} title={title ?? projectName ?? "Affaire"} {...head}
      below={sections ?? <AffairePagesSections />} />
  );
}
