import { redirect } from "next/navigation";
import { getUserContext } from "@/lib/auth/server";
import { allows } from "@/lib/auth/role-policy";
import { AffaireOnboardingClient } from "@/components/affaires/AffaireOnboardingClient";

export default async function NewAffairePage() {
  const { profile } = await getUserContext();
  if (!allows(profile, "create")) redirect("/dashboard/affaires");
  return <AffaireOnboardingClient />;
}
