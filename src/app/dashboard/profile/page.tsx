import { Suspense } from "react";

import { readFoCoefficientSettings } from "@/app/dashboard/_actions/fo-coefficients";
import { FoCoefficientSettings } from "@/components/estimates/FoCoefficientSettings";
import { LoadingState } from "@/components/layout/loading-state";
import { claudeKeyOffered } from "@/lib/ai/access/claude-key-offer";
import { getUserContext } from "@/lib/auth/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import ProfilePageClient from "./ProfilePageClient";

// Start the coefficient read with the route. A slow read never blocks the personal form.
// If the server cannot read them, the editor still has its normal client-side recovery.
async function Coefficients() {
  const { profile } = await getUserContext();
  const owner = profile?.tenant_id
    ? { userId: profile.id, tenantId: profile.tenant_id, isAdmin: profile.tenant_role === "admin" }
    : null;
  const snapshot = owner ? await readFoCoefficientSettings(owner).catch(() => null) : null;
  return <FoCoefficientSettings owner={owner} initial={snapshot} />;
}

export default async function ProfilePage() {
  const { tenantId, profile } = await getUserContext();
  const [takeoffEnabled, claudeKey] = tenantId && profile
    ? await Promise.all([isTakeoffEnabled(tenantId), claudeKeyOffered({ userId: profile.id, tenantId })])
    : [false, false];
  return (
    <ProfilePageClient takeoffEnabled={takeoffEnabled} claudeKey={claudeKey}>
      <Suspense fallback={<LoadingState label="Chargement des coefficients…" />}>
        <Coefficients />
      </Suspense>
    </ProfilePageClient>
  );
}
