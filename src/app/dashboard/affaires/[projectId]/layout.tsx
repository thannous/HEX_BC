import { Suspense } from "react";

import { AffairePageNavigation, AffairePagesSectionsFromAddress } from "@/components/affaires/affaire-page-navigation";
import { RememberAffaire } from "@/components/affaires/RememberAffaire";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { findReadableAffaireProject } from "@/lib/affaires/server";
import { getUserContext } from "@/lib/auth/server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";

async function RememberReadableAffaire({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  // The shell reads affaire addresses with the same rule: an id turned away here gets no affaire navigation there.
  if (!isAffaireId(projectId)) return null;
  const { tenantId } = await getUserContext();
  if (!tenantId) return null;
  const context = await getAuthenticatedContext();
  const project = await findReadableAffaireProject(context, projectId);
  // The affaire's name in the shell's sidebar on every one of its pages; an affaire the member cannot open lists no
  // section there.
  if (!project) return <AffairePageNavigation projectId={projectId} project={null} />;
  return (
    <>
      <RememberAffaire userId={context.userId} tenantId={context.tenantId} projectId={projectId} />
      <AffairePageNavigation projectId={project.id} project={{ name: project.name, clientName: project.client_name }} />
    </>
  );
}

export default function AffaireProjectLayout({ children, params }: {
  children: React.ReactNode; params: Promise<{ projectId: string }>;
}) {
  // The affaire's sections come first on its pages other than the hub (which has its own): read from the address
  // while the affaire is read, so the row is there from the first paint.
  return (
    <>
      <Suspense fallback={<AffairePagesSectionsFromAddress />}>
        <RememberReadableAffaire params={params} />
      </Suspense>
      {children}
    </>
  );
}
