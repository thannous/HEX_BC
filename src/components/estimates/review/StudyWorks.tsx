"use client";

import { useState } from "react";
import { Disclosure } from "@/components/ui/disclosure";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { consultationCsv, groupConsultationArticles } from "@/lib/estimates/price-proposal-consultation";
import { priceLabels, quantityIssue, studyCounts, studyCoverage, toObtain, type Study, type StudyRow } from "@/lib/estimates/review/study";
import { downloadBlob } from "@/lib/browser-download";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { foldWords } from "@/lib/text/fold";
import { plural } from "@/lib/text/plural";
import { displayUnit } from "@/lib/units/display";
import { InfoPopover } from "@/components/ui/info-popover";

export const filters = { all: "Tous les postes", obtain: "Prix à obtenir", ...priceLabels, labor: "Pose à compléter",
  quantities: "Quantités à revoir", controls: "Contrôles liés", others: "Hors chiffrage" };
export type WorkFilter = keyof typeof filters;
function matches(row: StudyRow, filter: WorkFilter) {
  if (filter === "all") return true;
  if (filter === "obtain") return toObtain(row);
  if (filter === "labor") return !!row.laborIssue;
  if (filter === "quantities") return quantityIssue(row);
  if (filter === "controls") return !!row.controls.length;
  if (filter === "others") return !row.active;
  return row.state === filter;
}

function download(rows: StudyRow[]) {
  // Do not collapse two different catalogue identities, purchasing conditions or unproved matches.
  const groups = Map.groupBy(rows, row => row.purchaseKey);
  const articles = [...groups.values()].flatMap(group => groupConsultationArticles(group.map(row => ({
    id: row.id, title: row.title, quantity: quantityIssue(row) ? null : row.quantity,
    unit_code: row.unit, section_path: [row.path || row.groupName],
  }))));
  downloadBlob(new Blob(["\uFEFF", consultationCsv(articles)], { type: "text/csv;charset=utf-8" }), "prix-a-obtenir.csv");
}
const tone = { missing: "danger", check: "warning", replace: "warning", documented: "success" } as const;

type Props = {
  rows: StudyRow[]; study: Study; filter: WorkFilter; marked: Set<string>; change(filter: WorkFilter): void;
  money(cents: number): string; focus(id: string): void; mark(row: StudyRow): void;
  consult?: (ids: string[]) => void; plan(id: string): void; sale(id: string): void; point(index: number): void;
};

function Coverage({ rows, money }: Pick<Props, "rows" | "money">) {
  const { covered, total, cents } = studyCoverage(rows);
  if (!total) return null;
  return <span className="text-xs tabular-nums">
    Vente brute HT · <strong>{cents == null ? "—" : money(cents)}</strong> · {covered}/{total} {total > 1 ? "postes couverts" : "poste couvert"}
  </span>;
}

function WorkLine({ row, saleId, actions }: { row: StudyRow; saleId?: string; actions: Props }) {
  const { study, money, marked, mark, focus, sale, point, plan } = actions;
  const flagged = marked.has(row.fingerprint);
  return <li className="grid gap-2 border-t border-border px-2 py-2">
    <div className="grid items-start gap-2 md:grid-cols-[minmax(12rem,2fr)_1fr_1.3fr_1fr_1fr]">
      <div>
        <Button variant="link" size="xs" type="button" className="max-w-full justify-start whitespace-normal text-left font-medium text-primary underline-offset-2 hover:underline"
          onClick={() => focus(row.id)}>{row.title}</Button>
        <div className="text-xs text-muted-foreground">{row.nature}</div>
      </div>
      <div className={quantityIssue(row) ? "text-warning" : ""}>
        <span className="md:hidden">Quantité · </span>{row.quantity == null ? "Inconnue" : QUANTITY_FORMAT.format(row.quantity) + " " + displayUnit(row.unit)}
        {row.provisional && <p>Provisoire</p>}
      </div>
      <div>{row.state ? <>
        <Badge variant={tone[row.state]}>{priceLabels[row.state]}</Badge>
        {row.cost != null && row.state !== "missing" && <p className="mt-1 text-xs">{money(row.cost)}/{displayUnit(row.unit) || "?"}</p>}
      </> : <span className="text-muted-foreground">Hors achats</span>}</div>
      <span className={row.laborIssue ? "text-warning" : ""}><span className="md:hidden">Pose · </span>
        {row.laborIssue ?? (row.hours == null || !Number(row.hours) ? "—" : QUANTITY_FORMAT.format(Number(row.hours)) + " h")}</span>
      <span className="font-medium tabular-nums"><span className="md:hidden">PU vente · </span>
        {row.active && row.sale ? money(row.sale) : "—"}</span>
    </div>
    {row.state && <p className="text-xs text-muted-foreground">{[row.source, ...row.reasons].filter(Boolean).join(" · ")}</p>}
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {row.active && <Button variant="link" size="xs" type="button" className="whitespace-normal text-primary underline" onClick={() => focus(row.id)}>Ouvrir la ligne</Button>}
      {(row.state === "check" || flagged) && <Button variant="link" size="xs" type="button" className="whitespace-normal text-primary underline" onClick={() => mark(row)}>
        {flagged ? "Retirer le signalement" : "Signaler un prix reconstitué"}
      </Button>}
      <Button variant="link" size="xs" type="button" className="whitespace-normal text-primary underline" onClick={() => plan(row.id)}>Voir A/B</Button>
      {saleId && study.canConsult && <Button variant="link" size="xs" type="button" className="whitespace-normal text-primary underline" onClick={() => sale(saleId)}>Historique de vente</Button>}
      {row.controls.map(i => <Button variant="link" size="xs" key={i} type="button" className="max-w-full justify-start whitespace-normal text-left text-primary underline"
        onClick={() => point(i)}>{study.titles[i]}</Button>)}
    </div>
  </li>;
}

export function StudyWorks(props: Props) {
  const { rows, study, filter, change, consult } = props;
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(60);
  const terms = foldWords(query).split(/\s+/).filter(Boolean);
  const visible = rows.filter(row => matches(row, filter) &&
    terms.every(term => foldWords(row.path + " " + row.title + " " + row.source).includes(term)));
  const groups = Map.groupBy(visible, row => row.group);
  const toPrice = visible.filter(toObtain);
  const subjects = new Map(study.subjects.flatMap(s => s.lines.map(id => [id, s.id] as const)));
  return <section className="grid gap-2">
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Rechercher un poste" placeholder="Poste, diamètre, référence…" className="min-w-0 flex-1 basis-48"
        value={query} onChange={event => setQuery(event.target.value)} />
      <NativeSelect aria-label="Filtrer les postes" value={filter} wrapperClassName="w-auto max-w-full" onChange={e => change(e.target.value as WorkFilter)}>
        {Object.entries(filters).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </NativeSelect>
      {toPrice.length > 0 && <>
        <Button type="button" variant="outline" onClick={() => download(toPrice)}>CSV · {toPrice.length} lignes à tarifer</Button>
        {consult && study.canConsult && <Button type="button" onClick={() => consult(toPrice.map(r => r.id))}>Préparer la consultation</Button>}
      </>}
    </div>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span className="mr-auto">{plural(visible.length, "poste")} · {plural(groups.size, "ouvrage ou rubrique", "ouvrages ou rubriques")}</span>
      {groups.size > 1 && <Coverage rows={visible} money={props.money} />}
      <InfoPopover size="sm" label="Aide : couverture des postes" title="Couverture des postes">
        <p>Avant remise générale. Postes complets seulement (quantité, achats, pose).</p>
      </InfoPopover>
      {toPrice.length > 0 && <p className="w-full">Les quantités à revoir restent vides dans le CSV.</p>}
    </div>
    {!visible.length && <p>Aucun poste dans cette sélection.</p>}
    {[...groups].slice(0, limit).map(([id, lines]) => {
      const first = lines[0], counts = studyCounts(lines);
      const issues = counts.missing + counts.replace;
      return <Disclosure key={JSON.stringify([id, filter, query])} className="min-w-0 rounded-control border border-border px-2"
        defaultOpen={groups.size === 1 || (filter !== "all" && groups.size < 6)} label={<span className="block py-2">
          <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span><span className="font-semibold">{first.groupName}</span>
              <span className="ml-2 text-xs text-muted-foreground">{first.kit ? "Kit" : "Rubrique"} · {plural(lines.length, "poste")}</span>
            </span>
            <Coverage rows={lines} money={props.money} />
          </span>
          <span className="mt-2 flex flex-wrap gap-2 text-xs sm:mt-1">
            {issues > 0 && <Badge variant="danger">{issues} PU à obtenir</Badge>}
            {counts.check > 0 && <Badge variant="warning">{counts.check} à vérifier</Badge>}
            {counts.labor > 0 && <Badge variant="warning">{counts.labor} pose à revoir</Badge>}
            {counts.quantities > 0 && <Badge variant="warning">{plural(counts.quantities, "quantité")} à revoir</Badge>}
            {counts.controls > 0 && <Badge variant="neutral">{plural(counts.controls, "contrôle")}</Badge>}
            {counts.purchases > 0 && <span className="self-center text-muted-foreground">{counts.documented}/{counts.purchases} achats documentés</span>}
          </span>
        </span>}>
        <div className="hidden grid-cols-[minmax(12rem,2fr)_1fr_1.3fr_1fr_1fr] gap-2 bg-surface-subtle px-2 py-2 text-xs text-muted-foreground md:grid">
          <span>Poste</span><span>Quantité</span><span>PU achat</span><span>Pose totale</span><span>PU vente</span>
        </div>
        <ul>{lines.map(row => <WorkLine key={row.id} row={row} saleId={subjects.get(row.id)} actions={props} />)}</ul>
      </Disclosure>;
    })}
    {groups.size > limit && <Button type="button" variant="outline" onClick={() => setLimit(n => n + 60)}>Afficher la suite des ouvrages</Button>}
  </section>;
}
