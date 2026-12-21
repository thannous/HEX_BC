import { Suspense } from "react";

import { AffairePageNavigation } from "@/components/affaires/affaire-page-navigation";
import { RememberAffaire } from "@/components/affaires/RememberAffaire";
import { SurveyOrigin } from "@/components/mobile/SurveyOrigin";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { affaireConsultations, findReadableAffaireProject } from "@/lib/affaires/server";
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
  // The affaire's sections in the shell's sidebar on every one of its pages; an affaire the member cannot open lists
  // none there.
  if (!project) return <AffairePageNavigation projectId={projectId} readable={false} />;
  return (
    <>
      <RememberAffaire userId={context.userId} tenantId={context.tenantId} projectId={projectId} />
      <SurveyOrigin affaireId={project.id} affaire={project.name} />
      <AffairePageNavigation projectId={project.id} readable estimating={(await affaireConsultations(projectId))?.estimating} />
    </>
  );
}

export default function AffaireProjectLayout({ children, params }: {
  children: React.ReactNode; params: Promise<{ projectId: string }>;
}) {
  // The affaire's sections for the shell's column on its pages other than the hub (which registers its own); the row
  // under 64rem is the page head's (AffairePageHead), read from the address from the first paint.
  return (
    <>
      <Suspense fallback={null}>
        <RememberReadableAffaire params={params} />
      </Suspense>
      {children}
    </>
  );
}
