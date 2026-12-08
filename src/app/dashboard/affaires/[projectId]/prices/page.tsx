import { notFound } from "next/navigation";

import { PricesManager } from "@/components/catalogue/PricesManager";
import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { getUserContext } from "@/lib/auth/server";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { notFoundOrRethrow } from "../_lib/not-found";

type Props = {
  params: Promise<{ projectId: string }>;
};

export default async function AffairePricesPage({ params }: Props) {
  const [{ projectId }, { tenantId }] = await Promise.all([
    params,
    getUserContext(),
  ]);

  if (!tenantId) {
    notFound();
  }

  const projectResult = await Promise.allSettled([
    fetchAffaireProjectBasic(projectId),
  ]);
  const [projectSettled] = projectResult;

  if (projectSettled.status === "rejected") notFoundOrRethrow(projectSettled.reason);

  const project = projectSettled.value;

  return (
    <>
      <AffairePageHead projectId={projectId} projectName={project.name} title="Prix fournisseurs"
        facts="Importez un bordereau CSV fournisseur dans le pipeline canonique de cette affaire, puis réutilisez ces prix dans le chiffrage." />

      <PricesManager embedded />
    </>
  );
}
