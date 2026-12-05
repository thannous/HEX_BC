import { Suspense } from "react";
import { z } from "zod";

import { AffairePageNavigation } from "@/components/affaires/affaire-page-navigation";
import { RememberAffaire } from "@/components/affaires/RememberAffaire";
import { findReadableAffaireProject } from "@/lib/affaires/server";
import { getUserContext } from "@/lib/auth/server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";

async function RememberReadableAffaire({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!z.uuid().safeParse(projectId).success) return null;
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
  return (
    <>
      {children}
      <Suspense fallback={null}>
        <RememberReadableAffaire params={params} />
      </Suspense>
    </>
  );
}
