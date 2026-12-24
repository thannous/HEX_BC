import Link from "next/link";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { posts, postKeys, simulate, type Metrics } from "@/lib/finance/metrics";
import type { Job, ProjectSource } from "@/lib/finance/plan";
import { parseEuroToCents } from "@/lib/money";
import { parseQuantity } from "@/lib/numeric-input/parsers";
import { cn } from "@/lib/utils";
import { eur, Figure, Figures, muted, num, Panel, percent, signed, Table, type View } from "./shared";

function Productivity({ job }: { job: Job }) {
  const [pace, setPace] = useState("1");
  const [cost, setCost] = useState("0");
  const p = job.production;
  if (!p) return null;
  const expense = parseEuroToCents(cost);
  const target = parseQuantity(pace);
  const result = expense !== null && target !== null ? simulate(job, target, expense) : null;
  return (
    <Panel
      title="Rendement de pose"
      help={{
        meaning:
          "Production réalisée par heure. La simulation suppose que la prévision de main-d’œuvre intègre déjà la cadence observée.",
        formula:
          "Heures économisées = quantité restante ÷ cadence actuelle − quantité restante ÷ cadence visée. Gain = heures économisées × coût horaire − coût de correction.",
        detail:
          num(p.delivered) +
          " " +
          p.unit +
          " ÷ " +
          num(p.spent) +
          " h · Reste " +
          num(p.left) +
          " " +
          p.unit +
          " à " +
          eur(p.hourlyCost) +
          "/h." +
          (result && target
            ? " Objectif · " +
              num(target, 3) +
              " " +
              p.unit +
              "/h. Gain · " +
              eur(result.savings) +
              " − " +
              eur(expense) +
              " = " +
              eur(result.gain)
            : ""),
        source: "Données de production de l’affaire. La simulation ne modifie pas le budget.",
      }}
    >
      <p className={muted}>
        Cadence actuelle de {num(p.delivered / p.spent, 3)} {p.unit}/h · {num(p.left)} {p.unit} à poser.
      </p>
      <div className="my-4 grid gap-4 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Cadence visée ({p.unit}/h)
          <Input inputMode="decimal" value={pace} onChange={(e) => setPace(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Coût de correction (€)
          <Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
        </label>
      </div>
      <p role="status" className="text-sm tabular-nums">
        {result ? (
          <>
            <b className="font-medium">Simulation · {signed(result.gain)}</b> · Marge de{" "}
            {percent(result.revised / job.sales)}
            <span className="mt-1 block text-muted-foreground">
              {num(Math.abs(result.hours))} h {result.hours < 0 ? "en plus" : "économisées"} ·{" "}
              {signed(result.savings)} avant correction
            </span>
          </>
        ) : (
          "Vérifiez la cadence, le coût et la cohérence avec le budget de main-d’œuvre."
        )}
      </p>
    </Panel>
  );
}

function Details({
  line,
  edit,
  source,
}: {
  line: Metrics["jobs"][number];
  edit: View["edit"];
  source?: ProjectSource;
}) {
  const { job, forecast, budget, delta } = line;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Panel
        title={job.name}
        actions={
          <Button variant="outline" onClick={() => edit({ kind: "jobs", item: job, source })}>
            Modifier le suivi
          </Button>
        }
        help={{
          meaning: "Origine des écarts de marge pour ce chantier, à ventes constantes.",
          formula:
            "Marge = ventes signées HT − coûts directs. Pour chaque poste, impact sur la marge = coût au budget − coût final prévu.",
          detail: eur(job.sales) + " − " + eur(job.sales - forecast) + " = " + eur(forecast),
          source: "Budget et coûts à terminaison saisis pour cette affaire.",
        }}
      >
        <Table title="Explication de la marge" headers={["Poste", ...(["Budget", "Prévision", "Impact"].map((label) => ({ label, figure: true as const })))]}>
          {postKeys.map((key) => {
            const pair = job[key];
            return (
              <tr key={key}>
                <th scope="row">{posts[key]}</th>
                <td data-figure>{eur(pair.budget)}</td>
                <td data-figure>{eur(pair.forecast)}</td>
                <td data-figure className={cn(pair.forecast > pair.budget && "text-danger")}>
                  {signed(pair.budget - pair.forecast)}
                </td>
              </tr>
            );
          })}
          <tr className="font-medium">
            <th scope="row">Marge HT</th>
            <td data-figure>{eur(budget)}</td>
            <td data-figure>{eur(forecast)}</td>
            <td data-figure>{signed(delta)}</td>
          </tr>
        </Table>
        {job.comment && <p className={cn(muted, "mt-4 break-words")}>{job.comment}</p>}
        {source && (
          <div className="mt-4 space-y-2 border-t border-border pt-2">
            <p className={muted}>
              {source.origin} · {eur(source.sales)} HT · Commandes visibles {eur(source.orders)} HT
            </p>
            <Link className={buttonVariants({ variant: "link" })} href={"/dashboard/affaires/" + source.id}>
              Ouvrir l’affaire
            </Link>
          </div>
        )}
        {job.projectId && !source && (
          <p className={muted}>Affaire d’origine indisponible. Le suivi reste inclus.</p>
        )}
      </Panel>
      {job.production ? (
        <Productivity key={JSON.stringify(job.production)} job={job} />
      ) : (
        <Panel title="Rendement de pose">
          <p className={muted}>
            Renseignez la production pour simuler une autre cadence.
          </p>
          <Button variant="link" className="mt-4" onClick={() => edit({ kind: "jobs", item: job, source })}>
            Renseigner la production
          </Button>
        </Panel>
      )}
    </div>
  );
}

export function Jobs({ metrics: m, edit, sources }: View & { sources: ProjectSource[] | null }) {
  const [active, setActive] = useState<string>();
  const [search, setSearch] = useState("");
  const selected = m.jobs.find((j) => j.job.id === active) ?? m.jobs[0];
  const tracked = new Set(m.jobs.map((j) => j.job.projectId));
  const options = sources?.filter(
    (s) => !tracked.has(s.id) && s.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const source = "Suivis renseignés dans Rentabilité. Un même chantier ne doit figurer qu’une fois.";
  return (
    <>
      <Figures>
        <Figure
          label="Marchés suivis HT"
          value={eur(m.sales || null)}
          note={m.jobs.length + (m.jobs.length === 1 ? " affaire suivie" : " affaires suivies")}
          help={{
            meaning: "Valeur des ventes retenue pour le suivi des chantiers.",
            formula: "Somme des marchés HT suivis, avenants signés compris. Les devis non repris sont exclus.",
            source,
          }}
        />
        <Figure
          label="Marge à terminaison"
          value={eur(m.sales ? m.forecast : null)}
          note={"Budget · " + eur(m.sales ? m.budget : null)}
          help={{
            meaning: "Résultat prévu des chantiers avant frais de structure.",
            formula: "Marchés suivis HT − coûts déjà réalisés et restant à engager, pour chaque poste.",
            detail: eur(m.sales) + " − " + eur(m.sales - m.forecast),
            source,
          }}
        />
        <Figure
          label="Écart de marge"
          value={m.sales ? signed(m.forecast - m.budget) : "—"}
          note={m.sales ? eur(m.decline) + " de baisse avant compensation" : "Aucun budget saisi"}
          alert={m.budget > m.forecast}
          help={{
            meaning: "Écart net des affaires incluant les améliorations et les pertes.",
            formula: "Marge à terminaison − marge au budget initial ajusté des avenants signés.",
            detail: eur(m.forecast) + " − " + eur(m.budget),
            source,
          }}
        />
      </Figures>
      <Panel
        title="Marge par affaire"
        actions={
          <Button variant="outline" onClick={() => edit({ kind: "jobs" })}>
            Ajouter un suivi
          </Button>
        }
        help={{
          meaning: "Les plus fortes baisses figurent en premier. Sélectionnez une affaire pour ouvrir ses coûts.",
          formula:
            "Taux = marge divisée par ventes HT. Écart en points = variation de marge divisée par ventes HT, multipliée par 100.",
          source,
        }}
      >
        {m.jobs.length ? (
          <Table
            title="Rentabilité des affaires"
            headers={[
              "Affaire",
              ...["Marché HT", "Taux initial", "Taux prévu", "Écart", "Marge prévue", "Variation"].map(
                (label) => ({ label, figure: true as const }),
              ),
            ]}
          >
            {m.jobs.map((l) => (
              <tr key={l.job.id} data-selected={l === selected || undefined}>
                <th scope="row">
                  <Button variant="link" aria-pressed={l === selected} onClick={() => setActive(l.job.id)}>
                    {l.job.name}
                  </Button>
                </th>
                <td data-figure>{eur(l.job.sales)}</td>
                <td data-figure>{percent(l.budget / l.job.sales)}</td>
                <td data-figure>{percent(l.forecast / l.job.sales)}</td>
                <td data-figure>{num((l.delta * 100) / l.job.sales, 1)} pt</td>
                <td data-figure>{eur(l.forecast)}</td>
                <td data-figure className={cn(l.delta < 0 && "text-danger")}>{signed(l.delta)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <p className={muted}>Aucune affaire suivie.{sources?.length ? " Reprenez-en une ci-dessous." : ""}</p>
        )}
      </Panel>
      {selected && (
        <Details
          key={selected.job.id}
          line={selected}
          edit={edit}
          source={sources?.find((s) => s.id === selected.job.projectId)}
        />
      )}
      {sources === null ? (
        <Alert variant="danger">Devis et commandes indisponibles. Rechargez la page.</Alert>
      ) : (
        sources.length > 0 && (
          <Panel
            title="Affaires à reprendre"
            help={{
              meaning:
                "Sources MergeOne accessibles à votre compte. Le suivi conserve les montants validés au moment de la saisie.",
              formula:
                "Dernière version acceptée par numéro, sinon devis externe unique. Déboursé repris d’un chiffrage figé et à jour seulement. Bons visibles en euros confirmés ou reçus. Une commande ne constitue pas un coût réalisé.",
              source:
                "Affaires actives de la société. Les autres devises et les sources ambiguës restent sans montant.",
            }}
          >
            <Input
              aria-label="Rechercher une affaire"
              placeholder="Rechercher une affaire"
              className="mb-4 max-w-sm"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Table
              title="Données disponibles"
              headers={[
                "Affaire",
                "Source",
                ...["Vendu HT", "Déboursé", "Commandes visibles"].map((label) => ({ label, figure: true as const })),
                "Suivi",
              ]}
            >
              {options?.map((s) => (
                <tr key={s.id}>
                  <th scope="row">{s.name}</th>
                  <td>{s.origin}</td>
                  <td data-figure>{eur(s.sales)}</td>
                  <td data-figure>{eur(s.cost)}</td>
                  <td data-figure>{eur(s.orders)}</td>
                  <td>
                    <Button variant="link" onClick={() => edit({ kind: "jobs", source: s })}>
                      Reprendre
                    </Button>
                  </td>
                </tr>
              ))}
            </Table>
            {!options?.length && <p className={muted}>Aucune autre affaire à afficher.</p>}
          </Panel>
        )
      )}
    </>
  );
}
