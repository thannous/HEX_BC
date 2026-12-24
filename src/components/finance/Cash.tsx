import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { calculate, sum, after, type Metrics } from "@/lib/finance/metrics";
import type { Company } from "@/lib/finance/plan";
import { formatDay } from "@/lib/format/fr";
import { cn } from "@/lib/utils";
import { companySource, date, eur, Figure, Figures, muted, Panel, signed, Table, type View } from "./shared";

export function cashHelp(c: Company, m: Metrics) {
  const w = m.lowest;
  return {
    meaning:
      "Le plus petit des 13 soldes de fin de semaine. Un découvert en cours de semaine peut passer inaperçu.",
    formula: "Chaque semaine, solde précédent + entrées − sorties. On conserve le minimum de ces 13 résultats.",
    detail:
      w.balance === null
        ? "Renseignez le solde de départ."
        : date(w.day, true) +
          " · " +
          eur(w.opening) +
          " + " +
          eur(w.income) +
          " − " +
          eur(w.expense) +
          " = " +
          eur(w.balance) +
          ". Seuil interne " +
          eur(c.threshold) +
          ".",
    source:
      "Solde au " +
      date(c.day, true) +
      ", flux saisis, soldes des factures émises avec date prévue et restitutions confirmées. Hors litiges et cautions.",
  };
}

function Trend({
  metrics,
  threshold,
  select,
}: {
  metrics: Metrics;
  threshold: number | null;
  select: (day: string) => void;
}) {
  const values = metrics.weeks.map((w) => w.balance ?? 0);
  const ceiling = Math.max(100, ...values, threshold ?? 0);
  const floor = Math.min(0, ...values, threshold ?? 0);
  const y = (v: number) => ((ceiling - v) / (ceiling - floor)) * 100;
  const points = values.map((v, i) => (i * 100) / 12 + "," + y(v)).join(" ");
  return (
    <div className="relative mx-4 mb-12 mt-6 h-40">
      <svg
        aria-hidden="true"
        className="absolute inset-0 size-full overflow-visible text-primary"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        {[0, 25, 50, 75, 100].map((n) => (
          <line
            key={n}
            x1={0}
            x2={100}
            y1={n}
            y2={n}
            vectorEffect="non-scaling-stroke"
            className="stroke-border"
          />
        ))}
        <polygon points={"0,100 " + points + " 100,100"} fill="currentColor" opacity={0.05} />
        {threshold !== null && (
          <line
            x1="0"
            x2="100"
            y1={y(threshold)}
            y2={y(threshold)}
            vectorEffect="non-scaling-stroke"
            className="stroke-warning"
            strokeDasharray="5 4"
            strokeWidth="1.5"
          />
        )}
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {metrics.weeks.map((w, index) => {
        const lowest = w.day === metrics.lowest.day;
        return (
          <Button
            variant="ghost"
            key={w.day}
            type="button"
            onClick={() => select(w.day)}
            aria-label={date(w.day, true) + " · " + eur(w.balance)}
            style={{ left: (index * 100) / 12 + "%" }}
            className="group absolute top-0 rounded-none border-none px-0 hover:bg-transparent h-full w-[8.33%] -translate-x-1/2 cursor-pointer text-xs outline-offset-2 focus-visible:outline-ring"
          >
            <span
              style={{ top: y(values[index]) + "%" }}
              className={cn(
                "absolute left-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-surface group-hover:bg-primary",
                lowest && "size-3 bg-primary",
              )}
            />
            <span
              className={cn(
                "absolute z-10 hidden whitespace-nowrap rounded-control border border-border bg-surface px-2 py-1 text-sm tabular-nums shadow-card group-hover:block group-focus-visible:block",
                index < 3 ? "left-1/2" : index > 9 ? "right-1/2" : "left-1/2 -translate-x-1/2",
              )}
              style={{ top: Math.max(-12, y(values[index]) - 26) + "%" }}
            >
              {eur(w.balance)}
            </span>
            {index % 3 === 0 && (
              <span
                className={cn(
                  "absolute top-full mt-2 whitespace-nowrap text-muted-foreground",
                  index === 0 ? "left-1/2" : index === 12 ? "right-1/2" : "left-1/2 -translate-x-1/2",
                  index % 6 !== 0 && "hidden sm:block",
                )}
              >
                {date(w.day)}
              </span>
            )}
          </Button>
        );
      })}
    </div>
  );
}

export function Chart({
  metrics: m,
  company: c,
  more,
}: {
  metrics: Metrics;
  company: Company;
  more?: () => void;
}) {
  const [picked, setPicked] = useState("");
  const week = m.weeks.find((w) => w.day === picked) ?? m.lowest;
  return (
    <Panel
      title="Trésorerie à 13 semaines"
      help={cashHelp(c, m)}
      actions={
        more && (
          <Button variant="link" onClick={more}>
            Voir les flux
          </Button>
        )
      }
    >
      {c.balance === null ? (
        <p className={muted}>Renseignez le solde bancaire dans « Données entreprise ».</p>
      ) : (
        <>
          <div className="flex flex-wrap justify-between gap-1 text-sm text-muted-foreground">
            <span>Départ · {eur(c.balance)}</span>
            {c.threshold !== null && <span>Seuil · {eur(c.threshold)}</span>}
          </div>
          <Trend metrics={m} threshold={c.threshold} select={setPicked} />
          <div
            aria-live="polite"
            className="flex flex-wrap items-baseline justify-between gap-1 border-t border-border pt-2 text-sm tabular-nums"
          >
            <b className="font-medium">
              {week === m.lowest ? "Minimum · " : ""}
              {date(week.day, true)}
              {/* In the cash tab, the figure « Solde minimum » already gives this amount until a week is picked. */}
              {(more || picked) && " · " + eur(week.balance)}
            </b>
            <span className="text-muted-foreground">
              + {eur(week.income)} / − {eur(week.expense)}
            </span>
          </div>
          {!more && (
            <ul className="mt-2 text-sm text-muted-foreground">
              {week.movements.map((f) => (
                <li key={f.id} className="flex justify-between gap-4 py-1">
                  <span>
                    {date(f.day)} · {f.name}
                  </span>
                  <span className="whitespace-nowrap tabular-nums">{signed(f.value)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}

export function Cash({ plan, metrics, edit }: View) {
  const c = plan.company;
  const [delay, setDelay] = useState("");
  const candidates = metrics.expected.filter((i) => i.expected! <= after(c.day, 91));
  const selected = candidates.find((i) => i.id === delay);
  const m = selected ? calculate(plan, selected.id) : metrics;
  const low = m.lowest.balance;
  const gap = low !== null && c.threshold !== null ? low - c.threshold : null;
  const movements = [...plan.flows].sort((a, b) => a.day.localeCompare(b.day));
  const source = "Flux libres, soldes clients et retenues confirmées sur les 91 jours suivant le solde de départ.";
  return (
    <>
      <Figures>
        <Figure
          label="Solde initial"
          value={eur(c.balance)}
          note={date(c.day, true)}
          onClick={() => edit({ kind: "company" })}
          help={{
            meaning: "Trésorerie disponible au départ de la prévision.",
            formula: "Somme des soldes bancaires rapprochés à la date retenue, hors lignes de crédit non tirées.",
            source: companySource,
          }}
        />
        <Figure
          label="Solde minimum"
          value={eur(low)}
          note={low === null ? "Solde à compléter" : date(m.lowest.day, true)}
          help={cashHelp(c, m)}
        />
        <Figure
          label="Écart au seuil"
          value={gap === null ? "—" : signed(gap)}
          note={
            gap === null
              ? "Solde ou seuil à compléter"
              : gap < 0
                ? "Financement à prévoir"
                : "Au-dessus du seuil ou à l’équilibre"
          }
          alert={gap !== null && gap < 0}
          help={{
            meaning: "Marge disponible au point bas. Un écart négatif signale un besoin de financement.",
            formula: "Minimum − seuil interne.",
            detail: eur(low) + " − " + eur(c.threshold),
            source: companySource,
          }}
        />
      </Figures>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(16rem,1fr)]">
        <Chart metrics={m} company={c} />
        <Panel title="Simuler un retard">
          <p className={muted}>Décaler de 14 jours un encaissement prévu, sans modifier la facture.</p>
          <NativeSelect
            className="my-4"
            aria-label="Encaissement à décaler"
            value={selected?.id ?? ""}
            onChange={(e) => setDelay(e.target.value)}
          >
            <option value="">Prévision centrale</option>
            {candidates.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} · {eur(i.outstanding)} · {i.reference}
              </option>
            ))}
          </NativeSelect>
          {selected ? (
            <p role="status" className="text-sm">
              Simulation du {date(selected.expected)} au {date(after(selected.expected!, 14))}. Minimum initial de{" "}
              {eur(metrics.lowest.balance)}.
            </p>
          ) : (
            !candidates.length && <p className={muted}>Aucune facture émise à encaisser sur 13 semaines.</p>
          )}
          <p className="mt-4 text-xs text-muted-foreground">
            Factures en litige ou sans prévision future · {metrics.open.length - metrics.expected.length}
          </p>
        </Panel>
      </div>
      <Panel
        title="Prévision hebdomadaire"
        help={{
          meaning: "Solde en fin de période, y compris le retard simulé le cas échéant.",
          formula: "Solde initial + entrées − sorties, reporté chaque semaine.",
          detail:
            "Entrées " + eur(sum(m.weeks, (w) => w.income)) + " · Sorties " + eur(sum(m.weeks, (w) => w.expense)),
          source,
        }}
      >
        <Table title="Soldes hebdomadaires" headers={["Semaine au", ...["Entrées", "Sorties", "Solde"].map((label) => ({ label, figure: true as const }))]}>
          {m.weeks.map((w) => (
            <tr key={w.day}>
              <th scope="row">{formatDay(w.day)}</th>
              <td data-figure>{eur(w.income)}</td>
              <td data-figure>{eur(w.expense)}</td>
              <td
                data-figure
                className={cn(
                  w === m.lowest && "font-semibold",
                  c.threshold !== null && w.balance !== null && w.balance < c.threshold && "text-danger",
                )}
              >
                {eur(w.balance)}
              </td>
            </tr>
          ))}
        </Table>
      </Panel>
      <Panel
        title="Autres flux"
        actions={
          <Button variant="outline" onClick={() => edit({ kind: "flows" })}>
            Ajouter un flux
          </Button>
        }
      >
        <p className={muted}>Hors factures clients et retenues, déjà comptées.</p>
        {movements.length > 0 && (
          <Table title="Mouvements saisis" headers={["Mouvement", "Date", { label: "Montant", figure: true }]}>
            {movements.map((f) => (
              <tr key={f.id}>
                <th scope="row">
                  <Button variant="link" onClick={() => edit({ kind: "flows", item: f })}>
                    {f.name}
                  </Button>
                </th>
                <td>
                  <span className="typo-data">{formatDay(f.day)}</span>
                  {(f.day <= c.day || f.day > after(c.day, 91)) && (
                    <Badge size="sm" className="ms-2">
                      Hors période
                    </Badge>
                  )}
                </td>
                <td data-figure>{signed(f.value)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </>
  );
}
