import type { Metadata } from "next";
import Link from "next/link";
import { PlusIcon } from "lucide-react";

import { DashboardAffaires } from "@/components/dashboard/DashboardAffaires";
import { buttonVariants } from "@/components/ui/button";
import { parseDashboardQuery } from "@/lib/affaires/dashboard-query";
import { fetchAffaireDashboardWorkspace } from "@/lib/affaires/server";
import { getUserContext } from "@/lib/auth/server";

export const metadata: Metadata = { title: "Accueil" };

export default async function DashboardPage({ searchParams }: Readonly<{
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>) {
  const query = parseDashboardQuery(await searchParams);
  const [{ profile }, data] = await Promise.all([getUserContext(), fetchAffaireDashboardWorkspace(query)]);
  const role = profile?.tenant_role ?? null;
  const canCreateAffaire = role === "admin" || role === "engineer";

  // The rail and the sidebar lead to every space: the home page keeps only its own action and the affaires.
  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <h1 className="sr-only">Accueil</h1>
      {canCreateAffaire ? (
        <div className="mb-4 flex justify-end">
          <Link href="/dashboard/affaires/new" prefetch={false} className={`${buttonVariants({ variant: "primary", size: "md" })} w-full sm:w-auto`}>
            <PlusIcon aria-hidden="true" /> Nouvelle affaire
          </Link>
        </div>
      ) : null}
      <DashboardAffaires data={data} query={query} />
    </div>
  );
}
