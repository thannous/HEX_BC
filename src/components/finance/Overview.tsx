import { Benchmarks } from "./Benchmarks";
import { ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { after, sum } from "@/lib/finance/metrics";
import { Chart, cashHelp } from "./Cash";
import {
  companySource,
  date,
  eur,
  Figure,
  Figures,
  num,
  Panel,
  percent,
  signed,
  type Tab,
  type View,
} from "./shared";

export function Overview({ plan, metrics: m, edit, go }: View & { go: (tab: Tab) => void }) {
  const c = plan.company;
  const min = m.lowest.balance;
  const gap = min !== null && c.threshold !== null ? min - c.threshold : null;
  const margin = m.sales ? m.forecast / m.sales : null;
  const variance = c.target !== null && m.result !== null ? m.result - c.target : null;
  const company = () => edit({ kind: "company" });
  const toBill = sum(m.drafts, (i) => i.ht);
  const overdue = sum(m.late, (i) => i.outstanding);
  const check = m.retained.filter(
    (g) =>
      !g.releaseDay || g.releaseDay <= c.day || (g.release !== "confirmed" && g.releaseDay <= after(c.day, 30)),
  );
  const priorities = [
    ...(gap !== null && gap < 0
      ? [
          {
            title: "Couvrir le manque de trésorerie",
            note: date(m.lowest.day, true),
            value: eur(-gap),
            open: () => go("cash"),
          },
        ]
      : []),
    ...(overdue
      ? [
          {
            title: "Examiner les retards clients",
            note: m.late.length === 1 ? "1 échéance dépassée" : m.late.length + " échéances dépassées",
            value: eur(overdue),
            open: () => go("invoices"),
          },
        ]
      : []),
    ...(m.losses.length
      ? [
          {
            title: "Revoir la marge",
            note: m.losses[0].job.name,
            value: signed(m.losses[0].delta),
            open: () => go("jobs"),
          },
        ]
      : []),
    ...(check.length
      ? [
          {
            title: "Vérifier les retenues",
            note: "À dater ou sous 30 jours",
            value: eur(sum(check, (g) => g.value)),
            open: () => go("guarantees"),
          },
        ]
      : []),
    ...(toBill
      ? [
          {
            title: "Préparer la facturation",
            note: "Situations en attente · HT",
            value: eur(toBill),
            open: () => go("invoices"),
          },
        ]
      : []),
  ];
  return (
    <>
      <Figures>
        <Figure
          label="Trésorerie minimale"
          value={eur(min)}
          onClick={() => go("cash")}
          note={min === null ? "Solde à renseigner" : date(m.lowest.day, true) + " · 13 semaines"}
          alert={gap !== null && gap < 0}
          help={cashHelp(c, m)}
        />
        <Figure
          label="Résultat de clôture"
          value={eur(m.result)}
          onClick={company}
          note={
            m.result === null
              ? "Prévision à compléter"
              : variance === null
                ? date(c.closing, true)
                : signed(variance) + " sur le budget"
          }
          alert={variance !== null && variance < 0}
          help={{
            meaning:
              "Résultat d’exploitation prévu après les frais de structure, avant résultat financier et impôt.",
            formula:
              "Résultat d’exploitation réalisé + résultat prévu sur le reste de l’exercice. L’écart compare ce total au budget annuel.",
            detail:
              eur(c.realized) +
              " + " +
              eur(c.remaining) +
              " · Budget " +
              eur(c.target) +
              " · Clôture " +
              date(c.closing, true),
            source: companySource,
          }}
        />
        <Figure
          label="Marge finale prévue"
          value={percent(margin)}
          onClick={() => go("jobs")}
          note={m.sales ? eur(m.forecast) + " sur " + eur(m.sales) + " HT" : "Aucune affaire suivie"}
          help={{
            meaning:
              "Part des ventes HT qui devrait rester après les coûts directs de toutes les affaires suivies, avant frais de structure.",
            formula:
              "Somme des marges prévues ÷ somme des ventes HT. Les affaires sont pondérées par leurs ventes.",
            detail: m.sales ? eur(m.forecast) + " ÷ " + eur(m.sales) + " = " + percent(margin) : undefined,
            source: "Affaires du suivi Rentabilité, tous exercices confondus.",
          }}
        />
        <Figure
          label="Marge perdue"
          value={m.jobs.length ? eur(m.decline) : "—"}
          onClick={() => go("jobs")}
          note={
            m.losses.length
              ? m.losses.length +
                (m.losses.length > 1 ? " affaires · " : " affaire · ") +
                signed(m.forecast - m.budget) +
                " net"
              : m.jobs.length
                ? "Aucune baisse prévue"
                : "À renseigner"
          }
          alert={m.decline > 0}
          help={{
            meaning: "Baisse de marge prévue sur les seules affaires en dérive, avant compensation par les gains.",
            formula:
              "Pour chaque baisse, marge budgétée − marge prévue. Additionner uniquement les pertes. L’écart net inclut aussi les hausses.",
            detail: m.losses.length
              ? m.losses
                  .slice(0, 5)
                  .map((j) => j.job.name + " " + signed(j.delta))
                  .join(" · ") +
                " · Gains " +
                eur(m.forecast - m.budget + m.decline)
              : undefined,
            source: "Budgets et prévisions HT du suivi Rentabilité.",
          }}
        />
      </Figures>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(18rem,1fr)]">
        <Chart metrics={m} company={c} more={() => go("cash")} />
        <Panel
          title="À examiner"
          help={{
            meaning: "Points à vérifier à la date de situation.",
            formula:
              "Seuil franchi, soldes clients échus, plus forte baisse de marge, retenues à vérifier sous 30 jours ou sans date, situations à facturer.",
            source: "Données de toutes les rubriques Finance.",
          }}
        >
          {priorities.length ? (
            <div className="divide-y divide-border">
              {priorities.map((p) => (
                <Button
                  variant="ghost"
                  type="button"
                  className="flex h-auto w-full text-foreground whitespace-normal px-0 font-normal cursor-pointer items-center justify-between gap-2 rounded-control py-2 text-left text-sm hover:bg-muted focus-visible:outline-ring"
                  key={p.title}
                  onClick={p.open}
                >
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{p.title}</span>
                    <span className="block text-xs text-muted-foreground">{p.note}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 tabular-nums">
                    {p.value}
                    <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                  </span>
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Aucune alerte sur les données renseignées.</p>
          )}
        </Panel>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Activité de l’entreprise</h2>
        <Benchmarks />
      </div>
      <Figures>
        <Figure
          label="Charge signée à 90 jours"
          value={percent(m.load)}
          onClick={company}
          note={c.contribution === null ? "Marge à renseigner" : eur(c.contribution) + " de marge prévue"}
          alert={m.load !== null && m.load > 1}
          help={{
            meaning:
              "Part de la capacité déjà occupée par les marchés signés. Au-delà de 100 %, les heures dépassent les disponibilités.",
            formula:
              "Heures signées planifiées ÷ heures productives disponibles, sur les mêmes 90 jours. La marge attendue est saisie séparément.",
            detail: m.load !== null ? num(c.signedHours!) + " h ÷ " + num(c.capacity!) + " h" : undefined,
            source: companySource,
          }}
        />
        <Figure
          label="Trésorerie générée"
          value={eur(c.operatingCash)}
          onClick={company}
          note="Exploitation · 12 mois glissants"
          alert={c.operatingCash !== null && c.operatingCash < 0}
          help={{
            meaning: "Argent dégagé par l’activité courante sur les 12 derniers mois.",
            formula:
              "Encaissements d’exploitation − décaissements d’exploitation. Hors emprunts, investissements et dividendes.",
            source: "Flux net d’exploitation du tableau de trésorerie, saisi dans « Données entreprise ».",
          }}
        />
        <Figure
          label="Besoin en fonds de roulement"
          value={eur(c.capital)}
          onClick={company}
          note={
            m.change === null
              ? "Comparaison mensuelle à compléter"
              : signed(m.change) + " depuis le mois précédent"
          }
          help={{
            meaning:
              "Le BFR mesure le financement absorbé par le cycle d’exploitation. Une hausse consomme de la trésorerie.",
            formula:
              "Stocks et travaux en cours + créances d’exploitation − dettes d’exploitation. Variation = BFR actuel − BFR précédent.",
            detail: eur(c.capital) + " − " + eur(c.previousCapital),
            source: companySource,
          }}
        />
      </Figures>
    </>
  );
}
