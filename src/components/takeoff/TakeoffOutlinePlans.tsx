"use client";

import { FilePlus2 } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import useSWR from "swr";

import { outlinePlansAction } from "@/app/dashboard/affaires/_actions/takeoff-estimate-outline";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { EstimateOutline } from "@/lib/takeoff/estimate-outline";
import type { SaveOutline } from "./TakeoffOutlineDialogue";

const Upload = dynamic(() => import("./PlanFileUploadZone").then(m => m.PlanFileUploadZone));
const Reading = dynamic(() => import("./PlanReadingDialog").then(m => m.PlanReadingDialog));

export function TakeoffOutlinePlans({ projectId, viewerKey, data, save, refresh }: {
  projectId: string; viewerKey: string; data: EstimateOutline; save?: SaveOutline; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reading, setReading] = useState("");
  const plans = data.plans ?? [];
  const { data: source, error, mutate } = useSWR(open && save ? ["outline-plans", viewerKey, projectId, data.live] : null,
    async () => unwrapTakeoffActionResult(await outlinePlansAction(projectId, viewerKey)), { shouldRetryOnError: false });
  const sheet = source?.sheet;
  const available = sheet?.rows.filter(row => !row.uncertainCoverage && !row.attempts.length && !plans.some(p => p.file === row.id));
  const selected = sheet?.rows.find(row => row.id === reading);
  if (!save && !plans.length) return null;
  return <div className="space-y-2 text-sm">
    {plans.map(plan => <div key={plan.file} className="flex flex-wrap justify-between gap-2 rounded-control bg-muted p-2">
      <span className="font-medium wrap-anywhere">{plan.name}</span>
      <span>{plan.status}</span>
      {save && !plan.launched && !data.live && <Button size="sm" variant="outline"
        onClick={() => { setOpen(true); setReading(plan.file); void mutate(); }}>Préparer la lecture</Button>}
    </div>)}
    {save && <Disclosure open={open} onOpenChange={setOpen} label={<span className="flex items-center gap-2">
      <FilePlus2 aria-hidden="true" className="size-4" />Ajouter un plan
    </span>}>
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">Le plan rejoint ce métré. Vous confirmerez sa lecture et son budget séparément{data.live ? " après la lecture en cours" : ""}.</p>
        {error ? <p role="alert">Plans indisponibles. <Button variant="link" onClick={() => void mutate()}>Réessayer</Button></p>
          : !sheet ? <p role="status">Lecture du dossier…</p> : <>
            {available?.length ? available.map(row => <div key={row.id} className="flex items-center justify-between gap-2">
              <span className="wrap-anywhere">{row.name}</span>
              <Button size="sm" variant="outline" aria-label={"Rattacher " + row.name} disabled={busy} onClick={async () => {
                setBusy(true);
                setMessage("");
                try {
                  await save({ kind: "attach", file: row.id }, data.revision);
                  void mutate();
                } catch (reason) {
                  setMessage(reason instanceof TakeoffActionError ? reason.message : "Ajout non enregistré. Vérifiez le dossier.");
                } finally { setBusy(false); }
              }}>Rattacher</Button>
            </div>) : <p>Aucun autre plan disponible dans ce jeu.</p>}
            {sheet.planSetId ? <Disclosure label="Importer un PDF dans le dossier">
              <Upload setId={sheet.planSetId} onUploadsComplete={() => void mutate()} />
            </Disclosure> : <p>Choisissez un jeu de plans dans les réglages du métré.</p>}
            {!source.dispatch && <p>La lecture par plan est désactivée.</p>}
            {reading && !selected && <p role="alert">La version de ce plan n&apos;est plus disponible.</p>}
          </>}
      </div>
    </Disclosure>}
    {message && <p role="status">{message}</p>}
    {sheet && selected && source?.dispatch && !data.live && !error && save &&
      <Reading projectId={projectId} sheet={sheet} rows={[selected]} all={false} title={"Lire le plan ajouté - " + selected.name}
        beforeLaunch={async (intent, file, revision) => {
          if (file !== selected.id) throw new Error("Plan différent");
          await save({ kind: "reserve", file, intent, revision }, data.revision);
        }}
        onClose={() => setReading("")} onDone={text => { setReading(""); setMessage(text); refresh(); void mutate(); }} />}
  </div>;
}
