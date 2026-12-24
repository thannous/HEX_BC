import { notFound } from "next/navigation";

import { DirectionDashboardPage } from "@/components/direction/DirectionDashboardPage";
import { getUserContext } from "@/lib/auth/server";
import {
  fetchDirectionDashboardPageData,
  type DirectionDashboardPageData,
} from "@/lib/direction/server";
import {
  parseDirectionDashboardQuery,
} from "@/lib/direction/schemas";
import { userErrorMessage } from "@/lib/http/user-error-message";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function logDirectionRoute(message: string) {
  console.log(`[direction-route] ${message}`);
}

export default async function DirectionDashboardRoute({ searchParams }: Props) {
  const [params, { profile, tenantId }] = await Promise.all([
    searchParams,
    getUserContext(),
  ]);

  if (!tenantId) {
    notFound();
  }

  const tenantRole = profile?.tenant_role ?? null;
  logDirectionRoute(
    `request tenant=${tenantId} role=${tenantRole ?? "none"}`
  );
  if (tenantRole !== "admin" && tenantRole !== "director") {
    notFound();
  }

  const query = parseDirectionDashboardQuery(params);
  let data: DirectionDashboardPageData;

  try {
    data = await fetchDirectionDashboardPageData(query);
  } catch (error) {
    logDirectionRoute(`failed message=${error instanceof Error ? error.message : String(error)}`);
    throw new Error(userErrorMessage(error, "Impossible de charger le cockpit direction."), { cause: error });
  }

  return (
    <DirectionDashboardPage
      data={data}
      initialQuery={query}
    />
  );
}
