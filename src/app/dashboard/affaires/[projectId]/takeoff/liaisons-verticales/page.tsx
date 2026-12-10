import Link from "next/link";
import { readReperage } from "@/lib/takeoff/reperage/server";
import { notFound } from "next/navigation";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { TakeoffVerticalRegister } from "@/components/takeoff/TakeoffVerticalRegister";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { getUserContext } from "@/lib/auth/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";
import { notFoundOrRethrow } from "../../_lib/not-found";

type Props = {
  params: Promise<{ projectId: string }>;
};

/** « Liaisons verticales » of the affaire, behind the métré module as its other pages. */
export default async function AffaireVerticalLinksPage({ params }: Props) {
  const [{ projectId }, { tenantId }] = await Promise.all([params, getUserContext()]);
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();
  if (!tenantId) notFound();
  if (!await isTakeoffEnabled(tenantId)) notFound();

  const project = await fetchAffaireProjectBasic(projectId).catch(notFoundOrRethrow);
  const register = await loadTakeoffVerticalRegister({ projectId }).catch(notFoundOrRethrow);

  const reperage = await readReperage(projectId).catch(() => {
    console.warn("Les compteurs de repérage des verticales sont indisponibles.");
    return null;
  });
  const counts: Record<string,number> = {};
  for (const mark of reperage?.marks ?? []) if (!mark.replace) counts[mark.vertical_id]=(counts[mark.vertical_id]??0)+1;
  return (
    <div className="journey-page">
      <AffairePageHead projectId={projectId} projectName={project.name} title="Liaisons verticales" stage="Étude"
        parents={[{ label: "Métrés", href: affaireTakeoffZoneHref(projectId) }]}
        facts="Chutes, colonnes et gaines techniques : longueurs et dalles traversées, calculées sur les niveaux du bâtiment." />
      {reperage && <Link className="underline" href={`/dashboard/affaires/${projectId}/takeoff/liaisons-verticales/reperage`}>Plan de repérage</Link>}
      <TakeoffVerticalRegister projectName={project.name} markCounts={reperage ? counts : undefined} key={`${register.revision}:${register.stack_revision}`} projectId={projectId} initial={register} />
    </div>
  );
}
