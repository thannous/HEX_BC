"use client";

import { useState } from "react";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { Button } from "@/components/ui/button";
import { consultationVersions } from "@/lib/estimates/consultation/read";

export function ConsultationEntry({ projectId }: { projectId: string }) {
  const [versions, setVersions] = useState<Awaited<ReturnType<typeof consultationVersions>>>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function show() {
    setPending(true);
    setError(false);
    try { setVersions(await consultationVersions(projectId)); }
    catch { setError(true); }
    finally { setPending(false); }
  }
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    <Button type="button" variant="outline" disabled={pending} onClick={() => void show()}>Consultations fournisseurs</Button>
    {error && <span role="alert">Impossible de lire les brouillons accessibles.</span>}
    {versions?.length === 0 && <span role="status">Un devis V3 modifiable est nécessaire.</span>}
    {versions?.map(v => <NavigationLink className="underline" key={v.id}
      href={`/dashboard/estimates/${v.id}/edit?consultation=1`}>Ouvrir les besoins V{v.number}</NavigationLink>)}
  </div>;
}
