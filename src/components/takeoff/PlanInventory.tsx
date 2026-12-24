"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { planInventoryAction } from "@/app/dashboard/affaires/[projectId]/plans/_actions/inventory";
import { comparisonPdf } from "@/components/affaires/comparison-pdf";
import { Alert } from "@/components/ui/alert";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { RevealOnHash } from "@/components/ui/reveal-on-hash";
import { plural } from "@/lib/text/plural";
import type { PlanSetListItem } from "@/lib/takeoff/types";

const Drawings = dynamic(() => import("@/components/affaires/PlanRevisionComparison").then(m => m.PlanPdfComparison), { ssr: false });

const INVENTORY_ID = "plans-par-contenu";

export function PlanInventory({ projectId, sets, version }: {
  projectId: string; sets: Pick<PlanSetListItem, "id" | "name" | "file_count" | "updated_at">[]; version: number;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const { data, error, mutate } = useSWR(["plan-inventory", projectId, version, sets.map(s => [s.id, s.updated_at, s.file_count])],
    () => planInventoryAction(projectId), { revalidateOnFocus: false, shouldRetryOnError: false });
  // The « Plans par contenu » link of the comparison opens the row it names.
  useEffect(() => {
    const show = () => { if (window.location.hash === `#${INVENTORY_ID}`) setOpen(true); };
    show();
    window.addEventListener("hashchange", show);
    return () => window.removeEventListener("hashchange", show);
  }, []);
  if (error) return <div className="px-6 pt-2 pb-4">
    <Alert variant="warning" action={<Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>Réessayer</Button>}>
      Regroupement indisponible.
    </Alert>
  </div>;
  if (!data) return data === null ? null
    : <p role="status" className="px-6 pb-4 text-sm text-muted-foreground">Vérification des copies des plans…</p>;
  const { groups, unverified } = data;
  const names = new Map(sets.map(set => [set.id, set.name]));
  const files = groups.map(group => group.plan);
  const a = files.find(file => file.id === first);
  const b = files.find(file => file.id === second);
  const choose = (label: string, value: string, other: string, change: (id: string) => void) =>
    <label className="grid min-w-0 flex-1 gap-1">{label}
      <NativeSelect aria-label={label} className="w-full" value={value} onChange={event => change(event.target.value)}>
        <option value="">Choisir un plan</option>
        {files.map(file => <option key={file.id} value={file.id} disabled={file.id === other}>
          {file.name} · {names.get(file.setId)}{file.revision ? " · indice " + file.revision : ""}
        </option>)}
      </NativeSelect>
    </label>;
  return <Disclosure id={INVENTORY_ID} label="Plans par contenu" count={groups.length} className="mx-6 mb-2 text-sm" contentClassName="grid gap-2"
    open={open ?? (unverified > 0 || groups.some(({ conflict }) => conflict))} onOpenChange={setOpen}>
    <RevealOnHash targetId={INVENTORY_ID} />
    {unverified > 0 && <p className="text-warning">
      {plural(unverified, "fichier à vérifier, gardé à part", "fichiers à vérifier, gardés à part")}.
    </p>}
    <ul className="max-h-80 divide-y overflow-auto">
      {groups.map(({ plan, copies, conflict }) => <li key={plan.id} className="grid gap-1 py-2">
        <strong className="break-all">{plan.name}{plan.revision && " · Indice " + plan.revision}</strong>
        {conflict ? <span className="text-warning">Rôles différents pour le même dessin.</span> :
          plan.roles.map(role => <span key={role}>{plan.manual ? "Choix conservé" : "Proposition"} · {role}</span>)}
        {(plan.uncertain || conflict) && <Link className="underline" href={`/dashboard/affaires/${projectId}?view=dossier#intake`}>Vérifier dans le dossier</Link>}
        {copies.length === 1 ? <span className="text-muted-foreground">{names.get(plan.setId)}</span> :
          <Disclosure label={`${copies.length} provenances · même contenu vérifié`}>
            {copies.map(copy => <p className="break-all" key={copy.id}>{names.get(copy.setId)} · {copy.name}
              {conflict && " · " + copy.roles.join(" / ")}</p>)}
          </Disclosure>}
      </li>)}
    </ul>
    {files.length < 2 && <p>Ajoutez une autre version du plan pour comparer.</p>}
    {files.length > 1 && <>
      <h3 className="font-semibold">Comparer les dessins sans chiffrage</h3>
      <p>Sans effet sur la référence vendue. Pour chiffrer un écart : « Comparer les jeux de plans ».</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {choose("Plan de départ", first, second, setFirst)}
        {choose("Version de travail", second, first, setSecond)}
      </div>
      {a && b && a.id !== b.id && <Drawings key={a.id + b.id} previous={comparisonPdf(a)} current={comparisonPdf(b)} />}
    </>}
  </Disclosure>;
}
