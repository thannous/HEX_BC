import type { ReactNode } from "react";

import { TakeoffToolsProvider } from "@/components/takeoff/TakeoffToolsProvider";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { isAssistantEnabled } from "@/lib/assistant/model";
import { getUserContext } from "@/lib/auth/server";
import { atelierPilotMode } from "@/lib/takeoff/atelier-sdk-pilot";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";

export default async function AffaireTakeoffLayout({ children, params }: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const enabled = process.env.MERGEONE_WEBMCP === "1";
  const atelierMode = atelierPilotMode();
  // The assistant's guided review of the gaps reads the page's views too, without WebMCP.
  if (!enabled && atelierMode !== "sdk" && !isAssistantEnabled()) return children;

  const [{ projectId }, { profile, tenantId }] = await Promise.all([params, getUserContext()]);
  if (!profile || !tenantId || !await isTakeoffEnabled(tenantId)) return children;
  // The page owns its error UI. Register only after the same affaire read it uses succeeds.
  const project = await fetchAffaireProjectBasic(projectId).catch(() => null);
  if (!project) return children;

  return <TakeoffToolsProvider projectId={projectId} projectName={project.name} tenantId={tenantId} userId={profile.id} enabled={enabled} atelierMode={atelierMode}>{children}</TakeoffToolsProvider>;
}
