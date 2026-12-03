import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { getUserContext } from "@/lib/auth/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";

export default async function ProfileLayout({ children }: { children: ReactNode }) {
  const { tenantId } = await getUserContext();
  return (
    <>
      {children}
      {tenantId && await isTakeoffEnabled(tenantId) && (
        <Link href="/dashboard/takeoff/gabarits" className={buttonVariants({ variant: "outline", className: "mt-6" })}>
          Mes gabarits de postes
        </Link>
      )}
    </>
  );
}
