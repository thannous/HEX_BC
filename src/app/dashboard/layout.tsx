import packageMetadata from "../../../package.json";

import { AssistantDock } from "@/components/assistant/AssistantDock";
import { shownDevVersion } from "@/app/dev-version-badge";
import { DashboardShell } from "@/components/DashboardShell";
import { PageSkeleton } from "@/components/layout/page-skeleton";
import { DashboardPageBoundary } from "@/components/navigation/DashboardPageBoundary";
import { NavigationFeedbackProvider } from "@/components/navigation/NavigationFeedback";
import { CommandPaletteLoader } from "@/components/navigation/CommandPaletteLoader";
import { UserProvider } from "@/lib/auth/user-context";
import { readAiRequestDefaultSource } from "@/lib/ai/request-settings-server";
import { WebVitalsReporterLoader } from "@/components/performance/WebVitalsReporterLoader";
import { isAssistantEnabled } from "@/lib/assistant/model";
import { getSupabase, getUserContext } from "@/lib/auth/server";
import { readActiveTenantMembership } from "@/lib/auth/tenant-context";

import DashboardLoading from "./DashboardLoading";

export const dynamic = "force-dynamic";

/**
 * Name of the active organisation for the shell. The profile already read the
 * active membership with its tenant: this per-request memo adds no round trip.
 */
async function readActiveTenantName(userId: string | null) {
  if (!userId) return null;
  try {
    const supabase = await getSupabase();
    const { tenantName } = await readActiveTenantMembership(supabase, userId);
    return tenantName;
  } catch {
    return null;
  }
}

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const { userEmail, profile } = await getUserContext();
  // The tenant name (per-request memoized with the active membership) and the local payer
  // preference are independent: resolve both concurrently once the profile is loaded.
  const [tenantName, aiDefaultSource] = profile?.tenant_id
    ? await Promise.all([
        readActiveTenantName(profile.id),
        readAiRequestDefaultSource({ userId: profile.id, tenantId: profile.tenant_id }).catch(() => null),
      ])
    : [null, null];
  const displayName = profile?.full_name || userEmail || "Compte";
  const appBuildId =
    process.env.VERCEL_GIT_COMMIT_SHA?.trim().slice(0, 7) || null;

  return (
    <UserProvider initialUserEmail={userEmail} initialProfile={profile} tenantName={tenantName} aiDefaultSource={aiDefaultSource}>
      <NavigationFeedbackProvider>
        <AssistantDock enabled={isAssistantEnabled()} webMcp={process.env.MERGEONE_WEBMCP === "1"}>
          <DashboardShell
            appBuildId={appBuildId}
            appVersion={packageMetadata.version}
            devVersion={shownDevVersion()}
            displayName={displayName}
            tenantName={tenantName}
          >
            <DashboardPageBoundary
              dashboard={<DashboardLoading />}
              estimate={<PageSkeleton variant="detail" label="Chargement du chiffrage…" />}
            >
              {children}
            </DashboardPageBoundary>
          </DashboardShell>
        </AssistantDock>
      </NavigationFeedbackProvider>
      <CommandPaletteLoader />
      <WebVitalsReporterLoader buildId={appBuildId} />
    </UserProvider>
  );
}
