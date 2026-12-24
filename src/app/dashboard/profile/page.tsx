import { Suspense } from "react";

import { readFoCoefficientSettings } from "@/app/dashboard/_actions/fo-coefficients";
import { FoCoefficientSettings } from "@/components/estimates/FoCoefficientSettings";
import { LoadingState } from "@/components/layout/loading-state";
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
  const { tenantId } = await getUserContext();
  const takeoffEnabled = Boolean(tenantId && await isTakeoffEnabled(tenantId));
  return (
    <ProfilePageClient takeoffEnabled={takeoffEnabled}>
      <Suspense fallback={<LoadingState label="Chargement des coefficients…" />}>
        <Coefficients />
      </Suspense>
    </ProfilePageClient>
  );
}
