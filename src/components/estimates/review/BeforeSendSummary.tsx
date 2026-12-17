"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NativeSelect } from "@/components/ui/native-select";
import { dpgfSummary, type ReviewCoverage, type ReviewGroup } from "@/lib/estimates/review/before-send-summary";
import type { Result } from "./useBeforeSendReview";

const labels = {
  quantified: "Quantifiées sans prix", estimated: "Écarts chiffrés", unknown: "Autres impacts inconnus",
  zero: "Sans prix à quantité nulle", information: "Informations", overview: "Vue d’ensemble",
} as const;
const priorities = ["quantified", "estimated", "unknown", "zero"] as const;

function DpgfChoice({ dpgf, disabled, annotated, choose }: {
  dpgf: NonNullable<ReviewCoverage["dpgf"]>; disabled: boolean; annotated: boolean; choose(id: string): void;
}) {
  const [id, setId] = useState(dpgf.selected ?? "");
  const pending = !!id && id !== dpgf.selected;
  const status = <p className={dpgf.status === "compared" ? "text-xs" : "text-xs text-warning"}>{dpgfSummary(dpgf)}</p>;
  if (!dpgf.options.length || (dpgf.selected && dpgf.options.length === 1)) return status;
  return <div className="grid gap-1">
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid min-w-0 flex-1 basis-64 gap-1 font-medium">
        DPGF contractuelle de référence
        <NativeSelect value={id} disabled={disabled} onChange={event => setId(event.target.value)}>
          {!dpgf.selected && <option value="">Choisir parmi les pièces et imports de l’affaire</option>}
          {dpgf.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </NativeSelect>
      </label>
      <Button type="button" disabled={!pending || disabled} onClick={() => choose(id)}>Comparer cette DPGF</Button>
    </div>
    {status}
    {pending && annotated && <p className="text-warning">Copiez vos décisions si nécessaire. Le changement de pièce relance les contrôles liés à cette référence.</p>}
  </div>;
}

function List({ title, rows }: { title: string; rows: string[] }) {
  if (!rows.length) return null;
  return <div>
    <h4 className="font-semibold">{title}</h4>
    <ul className="ml-4 mt-1 list-disc space-y-1">
      {rows.map((text, i) => <li key={i}>{text}</li>)}
    </ul>
  </div>;
}

export function BeforeSendSummary({ result, money, disabled, choose, show }: {
  result: Result; money(cents: number): string; disabled: boolean; choose(id: string): void; show(group: ReviewGroup): void;
}) {
  const { report, details, group, decisions } = result;
  const { bilan, limites } = report;
  if (!bilan) return null;
  const { excluded = [], unread = [], dpgf } = details ?? {};
  return <section className="grid min-w-0 shrink-0 gap-2 rounded-control bg-surface-subtle p-2 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      {!details?.study && <h3 className="font-semibold">Version {bilan.numero} · {money(bilan.montantHtCentimes)} HT</h3>}
      <span className="text-xs text-muted-foreground">Enregistrée le {new Date(report.revision).toLocaleString("fr-FR")}</span>
      <Badge variant={bilan.alertes ? "danger" : "neutral"}>{bilan.alertes} alerte{bilan.alertes > 1 ? "s" : ""}</Badge>
      <Badge variant={bilan.aVerifier ? "warning" : "neutral"}>{bilan.aVerifier} à vérifier</Badge>
    </div>
    {details && <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Filtrer les points de la revue">
        {priorities.map(key => <Button key={key} type="button" variant={group === key ? "secondary" : "outline"}
          aria-pressed={group === key} disabled={disabled || !details.groups[key].count}
          className="h-auto min-w-0 flex-col items-start gap-0 whitespace-normal px-2 py-2 text-left text-xs"
          onClick={() => show(group === key ? "overview" : key)}>
          <span className={"text-xl tabular-nums " + (key === "quantified" && details.groups[key].count ? "text-danger" : "")}>
            {details.groups[key].count}
          </span>
          {labels[key]}
        </Button>)}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
        {details.largest != null && <span className="font-semibold">Plus grand écart estimé · {money(details.largest)} HT</span>}
        <span>{details.pairs ? details.pairs + (details.pairs === 1 ? " paire de DN comparée" : " paires de DN comparées")
          : "Aucune paire de DN comparable"}</span>
        <span className="text-muted-foreground">Les écarts peuvent se recouper. Ne les additionnez pas.</span>
      </div>
    </>}
    {dpgf && <DpgfChoice dpgf={dpgf} disabled={disabled} annotated={Object.keys(decisions).length > 0} choose={choose} />}
    <Disclosure label="Pièces, indices et contrôles réalisés" count={bilan.pieces.length + " pièce" + (bilan.pieces.length > 1 ? "s" : "")}
      contentClassName="grid gap-4">
      <List title="Contrôles effectués" rows={bilan.controles} />
      <List title="Pièces retenues" rows={bilan.pieces} />
      {!bilan.pieces.length && <p>Aucune pièce retenue.</p>}
      <List title="Écartés du contrôle" rows={excluded} />
      <List title="Non lus ou incomplets" rows={unread} />
    </Disclosure>
    {limites.length > 0 && <Disclosure label={<span className="font-semibold text-warning">Revue partielle</span>}
      count={limites.length + " limite" + (limites.length > 1 ? "s" : "")}>
      <List title="Contrôles incomplets" rows={limites} />
    </Disclosure>}
    {details && <div className="flex flex-wrap items-center gap-x-4 text-xs">
      <Button type="button" variant="link" size="xs" disabled={disabled || !details.groups.overview.count}
        aria-pressed={group === "overview"} onClick={() => show("overview")}>Vue d’ensemble</Button>
      <Button type="button" variant="link" size="xs" disabled={disabled || !bilan.informations}
        aria-pressed={group === "information"} onClick={() => show("information")}>
        {bilan.informations} information{bilan.informations > 1 ? "s" : ""}
      </Button>
      {group !== "overview" && <span role="status" className="font-semibold">Filtre actif · {labels[group]}</span>}
    </div>}
  </section>;
}
