import { useState } from "react";
import Link from "next/link";
import type { EstimateSynthesis, SynthesisLine } from "@/lib/estimates/estimate-synthesis";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import styles from "./synthesis.module.css";

export function number(value: number, digits = 2) {
  return value.toLocaleString("fr-FR", { maximumFractionDigits: digits });
}

function percentage(value: number, total: number) {
  return total ? number(100 * value / total, 1) + " %" : "-";
}

type Props = {
  data: EstimateSynthesis;
  money(cents: number): string;
  base: string;
  selected: string;
  select(id: string): void;
};

function Bar({ value, total, text, color }: { value: number; total: number; text: string; color: string }) {
  return <div className={styles.metric}>
    <div><strong>{text}</strong><small>{percentage(value, total)}</small></div>
    <div className={styles.track}><span style={{ width: (total ? value / total * 100 : 0) + "%", background: color }} /></div>
  </div>;
}

function Labor({ data, money, selected, select }: Props) {
  return <>
    {!data.roles.length ? <p className={styles.muted}>Aucune heure de main-d&apos;œuvre renseignée.</p> : <div className={styles.roleScroll}>
      <table className="register-table">
        <thead><tr><th>Métier</th><th data-figure>Heures de base</th><th data-figure>Coût MO</th></tr></thead>
        <tbody>{data.roles.map(role =>
          <tr key={role.id} data-selected={role.id === selected || undefined}>
            <td>
              <Button variant="ghost" size="xs" className="h-auto whitespace-normal px-0 flex-wrap justify-start" type="button" aria-pressed={role.id === selected}
                onClick={() => select(role.id === selected ? "" : role.id)}>
                {role.label} <small>{role.rate ? money(role.rate) + "/h" : "Taux à vérifier"}</small>
              </Button>
            </td>
            <td data-figure><Bar value={role.hours} total={data.hours} text={number(role.hours) + " h"} color="var(--brand-blue-light)" /></td>
            <td data-figure><Bar value={role.cents} total={data.labor} text={money(role.cents)} color="var(--success)" /></td>
          </tr>)}</tbody>
        <tfoot><tr><th>Total</th><td data-figure>{number(data.hours)} h</td><td data-figure>{money(data.labor)}</td></tr></tfoot>
      </table>
    </div>}
    <div className={styles.foot}>
      <span>Coûts avant coefficient de vente</span>
      <Disclosure label="Calcul">
        <p>Heures : atelier + chantier. Coûts : taux horaire et coefficient de main-d&apos;œuvre compris.</p>
      </Disclosure>
    </div>
  </>;
}

const palette = ["var(--primary)", "var(--success)", "var(--brand-orange)", "var(--brand-accent-light)", "var(--muted-foreground)"];
const views = ["Achats par lot", "Types de FO", "Main-d'œuvre", "Vente HT"] as const;
type View = typeof views[number];
type Group = { name: string; amount: number; rows: SynthesisLine[]; others?: true };

function groupCosts(lines: SynthesisLine[], view: View) {
  const groups = new Map<string, Group>();
  for (const line of lines) {
    const id = view === "Types de FO" ? line.type : line.lotId;
    const name = view === "Types de FO" ? line.type : line.lot;
    const amount = view === "Vente HT" ? line.net : line.supplies;
    if (!amount) continue;
    const group = groups.get(id) ?? { name, amount: 0, rows: [] };
    group.rows.push(line);
    group.amount += amount;
    groups.set(id, group);
  }
  const sorted = [...groups.values()].sort((a, b) => b.amount - a.amount);
  if (sorted.length <= palette.length) return sorted;
  const tail = sorted.splice(palette.length - 1);
  return [...sorted, { others: true, name: "Autres (" + tail.length + ")", rows: tail.flatMap(t => t.rows),
    amount: tail.reduce((sum, t) => sum + t.amount, 0) }];
}

function Donut({ data, view, money, base }: Props & { view: View }) {
  const total = view === "Vente HT" ? data.lineTotal : data.supplies;
  const parts = groupCosts(data.lines, view);
  if (!total) return <p className={styles.muted}>Aucun montant à répartir.</p>;
  let cumulative = 0;
  const stops = parts.map(({ amount }, index) => {
    const start = cumulative;
    cumulative += amount;
    return palette[index] + " " + start * 100 / total + "% " + cumulative * 100 / total + "%";
  });
  return <>
    <div className={styles.donutRow}>
      <div aria-hidden className={styles.donut} style={{ background: "conic-gradient(" + stops.join(",") + ")" }} />
      <div className={styles.legend}>
        {parts.map((group, index) => <Disclosure key={index} label={<span className={styles.legendLabel}><i style={{ background: palette[index] }} /><span>{group.name}</span>
            <small>{percentage(group.amount, total)}</small><strong>{money(group.amount)}</strong>
          </span>}>
          {group.rows.map(row => <Link prefetch={false} key={row.id} href={base + "/edit?focusItemId=" + row.id}>
            <span>{row.title}{group.others && " - " + (view === "Types de FO" ? row.type : row.lot)}</span>
            <b>{money(view === "Vente HT" ? row.net ?? 0 : row.supplies)}</b>
          </Link>)}
        </Disclosure>)}
      </div>
    </div>
    <div className={styles.foot}>
      <span>{view === "Vente HT" ? (data.grossLines ? "Vente brute HT avant ajustements" : "Vente nette HT par lot") : view === "Types de FO" ? "Achats par type de fourniture" : "Achats et locations"}</span>
      <strong>{money(total)}</strong>
    </div>
  </>;
}

export function Breakdown(props: Props) {
  // Without an hour there is no labour to share out: the card opens on what there is.
  const [view, setView] = useState<View>(props.data.hours ? "Main-d'œuvre" : "Achats par lot");
  return <section className={styles.card}>
    <Tabs value={view} onValueChange={(next) => setView(next as View)} className={styles.breakdown}>
      <div className={styles.row}>
        <h2>Répartition</h2>
        <TabsList variant="line" aria-label="Répartition">
          {views.map(tab => <TabsTrigger key={tab} value={tab}>{tab}</TabsTrigger>)}
        </TabsList>
      </div>
      {views.map(tab => <TabsContent key={tab} value={tab} className={styles.view}>
        {tab === "Main-d'œuvre" ? <Labor {...props}/> : <Donut view={tab} {...props}/>}
      </TabsContent>)}
    </Tabs>
  </section>;
}
