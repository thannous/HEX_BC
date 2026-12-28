"use client";

import { useContext, useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, CircleAlert, Check, ChevronDown, LockKeyhole, Plus } from "lucide-react";
import { readSaleReferences } from "@/app/dashboard/_actions/sale-references";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { frenchDateOnly } from "@/lib/date-only";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { formatCurrency } from "@/lib/money";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import { saleSubjects, type SaleSubject } from "@/lib/estimates/review/sales-history";
import { salePatches, saleTotal } from "@/lib/estimates/sale-references/allocation";
import { statusLabels, type ReferenceList, type SaleQuery, type SaleRecord } from "@/lib/estimates/sale-references/contract";
import { findEstimateV3Line } from "@/lib/estimates/v3-editor";
import { displayUnit } from "@/lib/units/display";
import { FormulaContext } from "../context/EstimateFormulas";
import { useEstimateV3Grid } from "../v3/V3LineCells";
import type { PanelProps } from "./LineSales";
import { RecentSales } from "./RecentSales";
import { SaleForm } from "./SaleForm";

type Props = PanelProps & { query: SaleQuery; item: EditorEstimateItem; close(): void };

export default function SalePanel(props: Props) {
  const { items, query, item, currency, close } = props;
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revision, reload] = useState(0);
  const [result, setResult] = useState<ReferenceList | null>();
  const subject = useMemo(() => saleSubjects(items).find(s => s.id === item.id), [items, item.id]);
  const { owner: { userId, tenantId }, versionId, projectId, subjectId, token } = query;
  const eligible = !!subject;
  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;
    readSaleReferences({ versionId, projectId, subjectId, token, owner: { userId, tenantId } })
      .catch(() => null).then(value => { if (!cancelled) setResult(value); });
    return () => { cancelled = true; };
  }, [eligible, versionId, projectId, subjectId, token, userId, tenantId, revision]);
  const current = result && subject && result.subjectKey === subject.key &&
    result.quantity === subject.quantity && result.currency === currency;
  function refresh() {
    setResult(undefined);
    reload(n => n + 1);
    setAdding(false);
  }
  return <Sheet open onOpenChange={open => { if (!open) close(); }}>
    <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      overlayProps={{ className: "bg-slate-950/15 supports-backdrop-filter:backdrop-blur-none" }}>
      <SheetHeader className="gap-2 border-b px-4">
        <div className="flex items-center justify-between gap-2 pr-12">
          <SheetTitle className="text-lg font-semibold">Prix de vente</SheetTitle>
          {current && result.canRecord && !adding && <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus /> Ajouter
          </Button>}
        </div>
        <SheetDescription className="wrap-anywhere">
          <strong className="block text-base text-foreground">{item.title}</strong>
          {item.description}
        </SheetDescription>
      </SheetHeader>
      <div className="grid gap-4 p-4">
        {!subject ? <p role="status">Vérifiez le lien au catalogue, l&apos;unité, la quantité et les composants chiffrés de cette ligne.</p>
          : result === undefined ? <p role="status">Recherche des prix…</p>
          : !current ? <div className="grid gap-2"><p role="alert">Historique indisponible. Vérifiez que le devis est enregistré.</p>
            <Button type="button" variant="outline" onClick={refresh}>Réessayer</Button></div>
          : adding ? <SaleForm query={query} unit={subject.unit} currency={currency} cancel={() => setAdding(false)} saved={() => { setSaved(true); refresh(); }} />
          : <Comparison {...props} result={result} subject={subject} saved={saved} />}
      </div>
    </SheetContent>
  </Sheet>;
}

function Comparison({ query, currency, subject, result, flags, apply, close, saved }: Props & {
  result: ReferenceList; subject: SaleSubject; saved: boolean;
}) {
  const grid = useEstimateV3Grid();
  const formulas = useContext(FormulaContext);
  const [filter, setFilter] = useState("");
  const [selected, select] = useState<SaleRecord>();
  const [confirm, setConfirm] = useState<"price" | "reset">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const rows = result.rows.filter(row => !filter || row.status === filter);
  const money = (cents: number) => formatCurrency(cents, currency);
  const calculated = subject.lines.map(item => grid && findEstimateV3Line(grid.lines, item.id));
  const imposed = subject.lines.some(line => line.imposed_pu_ht_cents != null);
  const formula = subject.lines.some(item => formulas?.lookup(item, "imposed_pu_ht_cents"));
  const cost = calculated.reduce((sum, line) => sum + (line?.cost_ht_cents ?? 0), 0);
  const incomplete = calculated.some((line, i) => !line?.cost_ht_cents ||
    flags[subject.lines[i].id]?.some(flag => flag.startsWith("missing_") || flag === "labor_split_incomplete" || flag === "line_nature_mismatch"));
  const available = !formula && !!apply && calculated.every((line, i) => line && line.pricing_status === "priced"
    && (!subject.kit || line.pu_ht_cents === subject.lines[i].pu_ht_cents));
  const total = selected && saleTotal(subject.quantity, selected.cents);
  const patches = selected?.comparable && total ? salePatches(subject, selected.cents, query.token) : null;
  function choose(row?: SaleRecord) {
    select(row);
    setConfirm(undefined);
    setError(false);
  }
  async function commit() {
    const changes = confirm === "reset" ? salePatches(subject, null, query.token) : patches;
    if (!changes || !available || !apply || busy || !confirm) return;
    setBusy(true);
    if (await apply(changes).catch(() => false)) close();
    else {
      setError(true);
      setBusy(false);
      setConfirm(undefined);
    }
  }
  return <>
    {saved && <p role="status">Référence enregistrée. Le devis reste inchangé.</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      {incomplete ? <Badge variant="warning"><CircleAlert /> Coût incomplet</Badge> : <Badge>Déboursé - {money(cost)}</Badge>}
      <NativeSelect size="sm" wrapperClassName="w-auto" aria-label="Filtrer les références" disabled={busy} value={filter}
        onChange={e => { choose(); setFilter(e.target.value); }}>
        <option value="">Toutes</option>
        {Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </NativeSelect>
    </div>
    <div className="grid gap-1">
      <h3 className="mb-1 font-semibold">Références - PU HT avant remise</h3>
      {result.partial && <p role="status" className="text-warning">Recherche partielle.{!result.canRecord && " Saisie indisponible."}</p>}
      {!rows.length && <p className="text-muted-foreground">Aucune référence disponible pour cette sélection.</p>}
      <RecentSales key={filter} rows={rows} onPage={() => choose()}>{row => {
        const active = selected?.id === row.id;
        return <div key={row.id} className={active ? "rounded-control border border-primary bg-primary/5" : "rounded-control border border-transparent"}>
          <Button type="button" variant="ghost" disabled={busy} aria-expanded={active}
            className="h-auto w-full justify-start gap-2 px-2 py-2 text-left whitespace-normal" onClick={() => choose(active ? undefined : row)}>
            {!row.comparable ? <ArrowLeftRight aria-hidden="true" /> : <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-border-strong">
              {active && <Check className="size-3" />}
            </span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{row.project}</span>
              <span className="flex flex-wrap items-center gap-1 text-xs font-normal text-muted-foreground">
                {row.visibility === "personal" && <LockKeyhole className="size-3" />}
                {frenchDateOnly(row.date)} - {QUANTITY_FORMAT.format(row.quantity)} {displayUnit(row.unit)}
              </span>
            </span>
            <span className="grid max-w-[50%] justify-items-end gap-1 text-right tabular-nums wrap-anywhere">{money(row.cents)} / {displayUnit(row.unit)}
              {row.comparable ?
                <Badge size="sm" variant={row.status === "accepted" ? "success" : row.status === "sent" ? "info" : "neutral"}>{statusLabels[row.status]}</Badge> :
                <span className="text-xs font-medium text-warning">Périmètre à vérifier</span>}
            </span>
            <ChevronDown className={active ? "rotate-180" : ""} />
          </Button>
          {active && <div className="grid gap-1 px-2 pb-2 text-xs wrap-anywhere">
            {row.link ? <a href={row.link} className="underline" target="_blank" rel="noreferrer">{row.source}</a>
              : <span>Saisie - {row.visibility === "personal" ? "Moi uniquement" : "Entreprise"} - {row.source}</span>}
            <span>{row.note}</span>
            {!row.comparable && <span className="text-warning">Unité, composition ou pose différentes ou non confirmées : consultation seule.</span>}
          </div>}
        </div>;
      }}</RecentSales>
    </div>
    <div className="grid gap-2 border-t pt-4">
      <div className="flex justify-between gap-2">
        <div>Quantité du devis<strong className="block">{QUANTITY_FORMAT.format(subject.quantity)} {displayUnit(subject.unit)}</strong></div>
        <div className="text-right">Total HT simulé<strong className="block text-xl tabular-nums" aria-live="polite">
          {selected?.comparable && total ? money(total) : "-"}</strong></div>
      </div>
      {incomplete && <span className="text-xs text-muted-foreground">Marge inconnue</span>}
      {selected?.comparable && total && cost > total && <p className="text-warning">Vente inférieure aux coûts connus.</p>}
      {formula ? <p>PU calculé par une formule : modifiez-la dans la grille.</p> :
        !available ? <p>Attendez le calcul de la ligne avant d&apos;appliquer un prix.</p> :
        selected?.comparable && !patches && <p>Répartition impossible. Vérifiez les quantités et les PU des composants.</p>}
      {error && <p role="alert">Modification refusée. Rouvrez les prix de vente.</p>}
      {confirm ? <>
        <p>{confirm === "reset" ? "Retirer tous les PU imposés de cette ligne et revenir au calcul ?" :
          `Pose et prestations vérifiées ? Confirmez ${money(selected!.cents)} par ${displayUnit(subject.unit)} avant remise.${subject.kit
            ? " Le montant sera réparti au prorata des ventes des composants." : ""}${imposed ? " Les PU imposés actuels seront remplacés." : ""}`}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(undefined)}>Annuler</Button>
          <Button type="button" disabled={busy || !available || (confirm === "price" && !patches)} onClick={commit}>Confirmer</Button>
        </div>
      </> : <>
        <Button type="button" disabled={!patches || !available} onClick={() => setConfirm("price")}>Appliquer à la ligne</Button>
        {imposed && <Button type="button" variant="outline" disabled={!available} onClick={() => setConfirm("reset")}>Revenir au prix calculé</Button>}
      </>}
    </div>
  </>;
}
