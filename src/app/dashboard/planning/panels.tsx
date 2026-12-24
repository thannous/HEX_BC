import { Download } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/ui/chips";
import { InfoPopover } from "@/components/ui/info-popover";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { downloadBlob } from "@/lib/browser-download";
import {
  type Week,
  type Ticket,
  type Person,
  days,
  issues,
  h,
  hours,
  sites,
  staff,
  rate,
  total,
  euro,
  accepted,
  exportCsv,
  notation,
  costs,
  tickLabels,
  ticketDetails,
  tickAction,
  summarize,
} from "./model";
import type { Finding } from "./findings";
import styles from "./planning.module.css";

/** A dense table that keeps the inset of the card's title. */
const REPORT = "register-table [--register-table-edge:var(--space-6)] " + styles.report;

type TicketProps = { week: Week; openTicket: (t: Ticket) => void };
function ExportButton({ week, kind }: { week: Week; kind: "paie" | "regie" }) {
  const csv = exportCsv(week, kind);
  return (
    <Button
      // Beside the step of a ticket, its one ink action, the export stays quiet.
      variant={kind === "paie" ? "primary" : "outline"}
      disabled={!csv}
      onClick={() => {
        if (csv)
          downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), "Simulation-" + kind + "-S50.csv");
      }}
    >
      <Download />
      Exporter {kind === "paie" ? "la prépaie" : "les bons visés"}
    </Button>
  );
}

export function Review({
  week,
  found,
  openDay,
  openTicket,
}: TicketProps & { found: Finding[]; openDay: (p: Person, day: number, plan?: boolean) => void }) {
  const pending = issues(week);
  // A missing statement is already listed with the statements to complete.
  const groups = new Map<string, Finding[]>();
  for (const f of found) {
    if (!f.plan && f.kind === "unassigned" && f.person.shifts[f.day].pending) continue;
    const key = f.person.id + ":" + f.day;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return (
    <div className={styles.stack}>
      <RegisterCard title="Relevés des salariés">
        {!pending.length && <p className={styles.good}>Tous les relevés sont prêts.</p>}
        {pending.map(({ person, day }) => {
          const s = person.shifts[day];
          return (
            <div key={person.id + day} className={styles.row}>
              <div>
                <strong>
                  {person.name} · {days[day]} décembre
                </strong>
                <p>
                  {!s.parts.length
                    ? "Présence confirmée, affaire à renseigner."
                    : notation(s.parts) + " · Répartition à valider."}
                </p>
                <small>
                  Présence {h(s.present)} · Imputé {h(hours(s.parts))} · Absence {h(s.absence)}
                </small>
              </div>
              <Button variant="outline" onClick={() => openDay(person, day)}>{s.parts.length ? "Contrôler" : "Compléter"}</Button>
            </div>
          );
        })}
      </RegisterCard>
      <RegisterCard title="Interventions en régie">
        {week.tickets.map((t) => {
          const { observed, claimed } = ticketDetails(week, t);
          return (
            <div className={styles.row} key={t.ref}>
              <div>
                <strong>
                  {t.team} · {t.ref}
                </strong>
                <p>
                  {t.work} · {sites[t.site].name}
                </p>
                <small>
                  {h(observed)} constatées · {h(claimed)} au bon
                </small>
              </div>
              <Badge size="sm" variant={accepted(t) ? "success" : "warning"}>
                {tickLabels[t.stage]}
              </Badge>
              <Button variant="outline" onClick={() => openTicket(t)}>
                Ouvrir le bon
              </Button>
            </div>
          );
        })}
      </RegisterCard>
      <RegisterCard
        title="Chevauchements et heures non affectées"
        actions={
          <InfoPopover label="Hypothèses de l’aperçu" title="Hypothèses de l’aperçu">
            Journée de 8 h à 12 h puis de 13 h à 16 h. Absence partielle en fin de journée.
          </InfoPopover>
        }
      >
        {!groups.size && <p className={styles.good}>Aucun écart.</p>}
        {[...groups.values()].map((notes) => {
          const { person, day } = notes[0];
          const s = person.shifts[day];
          const title = person.name + " · " + days[day];
          return (
            <div key={person.id + day} className={styles.row}>
              <div>
                <strong>{title} décembre</strong>
                {notes.map((note) => (
                  <p key={note.text}>{note.text}</p>
                ))}
                <small>
                  {person.supplier ? "Régie · " : ""}
                  {person.team} · Prévu {notation(s.plan) || "aucun créneau"}
                  {s.absence > 0 && " · Absence " + h(s.absence)}
                </small>
              </div>
              {!person.supplier && s.present > 0 && (
                <Button
                  variant="outline"
                  aria-label={(notes[0].plan ? "Corriger le planning · " : "Imputer les heures · ") + title}
                  onClick={() => openDay(person, day, notes[0].plan)}
                >
                  {notes[0].plan ? "Corriger le planning" : "Imputer les heures"}
                </Button>
              )}
            </div>
          );
        })}
      </RegisterCard>
    </div>
  );
}

export function Tickets({
  week,
  ticket: t,
  openTicket,
  step,
}: TicketProps & { ticket: Ticket; step: () => void }) {
  const { people, observed, byDay, added, claimed, cost } = ticketDetails(week, t);
  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        <ChoiceChips
          variant="filter"
          label="Bon de régie"
          options={week.tickets.map((item) => ({ value: item.ref, label: item.team + " · " + tickLabels[item.stage] }))}
          value={t.ref}
          onValueChange={(ref) => openTicket(week.tickets.find((item) => item.ref === ref)!)}
        />
        <ExportButton kind="regie" week={week} />
      </div>
      <RegisterCard title={sites[t.site].name + " · " + t.work}>
        <p className="mb-4 text-sm text-muted-foreground">
          {t.ref} · V{t.disputed && !added ? 2 : 1} · Contrat {t.contract} · Plafond {h(t.limit)}
        </p>
        <RegisterTableScroll label="Heures du bon" className="-mx-6">
          <table className={REPORT} data-register="atelier">
            <thead>
              <tr>
                <th scope="col">Intervenant</th>
                {days.map((d) => (
                  <th key={d} scope="col" data-figure>
                    {d}
                  </th>
                ))}
                <th scope="col" data-figure>
                  Constaté
                </th>
                <th scope="col" data-figure>
                  Au bon
                </th>
              </tr>
            </thead>
            <tbody>
              {people.map((p, i) => {
                const n = total(p.shifts, (s) => s.present);
                return (
                  <tr key={p.id}>
                    <th scope="row">{p.name}</th>
                    {p.shifts.map((s, j) => (
                      <td key={j} data-figure>{s.present ? h(s.present) : "Annulé"}</td>
                    ))}
                    <td data-figure>{h(n)}</td>
                    <td data-figure>{h(n + (i === 0 ? added : 0))}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                {byDay.map((n, j) => (
                  <td key={j} data-figure>
                    {h(n)}
                  </td>
                ))}
                <td data-figure>{h(observed)}</td>
                <td data-figure>{h(claimed)}</td>
              </tr>
            </tfoot>
          </table>
        </RegisterTableScroll>
        {added ? (
          <p className={"my-4 text-sm " + styles.warn}>
            Lina Vasseur · 8 h déclarées mercredi pour 7 h constatées. Écart de 50 € HT à corriger avant le visa.
          </p>
        ) : (
          <p className="my-4 text-sm">
            {t.disputed
              ? "La version 2 du bon remplace les 141 h initiales par 140 h."
              : "Les 7 h annulées mercredi sont déduites du bon."}
          </p>
        )}
        <div className={styles.summary}>
          <span>
            Tarif <b>{euro(t.rate)}/h</b>
          </span>
          <span>
            Bon reçu HT <b>{euro(claimed * t.rate)}</b>
          </span>
          <span>
            Coût visé HT <b>{euro(cost)}</b>
          </span>
        </div>
        <div className={"mt-4 " + styles.row}>
          <p className="text-sm">
            {t.stage === "matched"
              ? "Facture " + t.invoice + " rapprochée · coût inchangé."
              : "Simulation : rien n’est envoyé au prestataire."}
          </p>
          <Button disabled={t.stage === "matched"} onClick={step}>
            {tickAction[t.stage]}
          </Button>
        </div>
      </RegisterCard>
    </div>
  );
}

export function Payroll({ week, review }: { week: Week; review: () => void }) {
  const people = staff(week);
  const pending = issues(week).length;
  const teams = Array.from(new Set(people.map((p) => p.team)));
  function row(name: string, group: Person[]) {
    const { present, allocated, depot, absence } = summarize(group);
    return (
      <tr key={name}>
        <th scope="row">{name}</th>
        <td data-figure>{h(present)}</td>
        <td data-figure>{h(allocated - depot)}</td>
        <td data-figure>{h(depot)}</td>
        <td data-figure>{h(absence)}</td>
        <td className="ps-6">
          {group.some((p) => p.shifts.some((s) => s.pending)) ? (
            <Badge size="sm" variant="warning">
              À traiter
            </Badge>
          ) : (
            <Badge size="sm" variant="success">
              Prêt
            </Badge>
          )}
        </td>
      </tr>
    );
  }
  return (
    <div className={styles.stack}>
      {pending > 0 && (
        <Alert
          variant="warning"
          action={
            <Button size="sm" variant="outline" onClick={review}>
              Contrôler les relevés
            </Button>
          }
        >
          Export suspendu jusqu’à validation de chaque journée.
        </Alert>
      )}
      <RegisterCard
        flush
        title={"Prépaie des " + people.length + " salariés"}
        actions={<ExportButton kind="paie" week={week} />}
        footer={<span className="text-sm text-muted-foreground">Les intervenants en régie sont hors prépaie.</span>}
      >
        <RegisterTableScroll label="Prépaie par équipe">
          <table className={REPORT} data-register="atelier">
            <thead>
              <tr>
                <th scope="col">Équipe</th>
                {["Présence", "Chantier", "Dépôt", "Absence"].map((label) => (
                  <th key={label} scope="col" data-figure>
                    {label}
                  </th>
                ))}
                <th scope="col" className="ps-6">Contrôle</th>
              </tr>
            </thead>
            <tbody>
              {teams.map((team) =>
                row(
                  team,
                  people.filter((p) => p.team === team),
                ),
              )}
            </tbody>
            <tfoot>{row("Total", people)}</tfoot>
          </table>
        </RegisterTableScroll>
      </RegisterCard>
    </div>
  );
}

export function Finance({ week }: { week: Week }) {
  const rows = costs(week);
  const sum = (field: "budget" | "labor" | "supplier" | "delta") => total(rows, (r) => r[field]);
  const ready = !rows.some((r) => r.pending);
  const depot = total(staff(week), (p) =>
    total(p.shifts, (s) => total(s.approved, (a) => (a.site === "D" ? a.hours : 0))),
  );
  return (
    <div className={styles.stack}>
      {!ready && (
        <Alert variant="warning">Montants provisoires : relevés validés et bons visés seulement.</Alert>
      )}
      <RegisterCard
        flush
        title="Coûts directs par affaire · HT"
        actions={
          <InfoPopover label="Hypothèses de calcul" title="Hypothèses de calcul">
            Hypothèses fictives · {euro(rate)}/h en interne, tarif contractuel en régie, prix de vente et autres coûts
            constants.
          </InfoPopover>
        }
        footer={
          <span className="text-sm text-muted-foreground">
            Dépôt : {h(depot)}, {euro(depot * rate)} hors marge directe.
          </span>
        }
      >
        <div className="border-y border-border-subtle px-6">
          <KeyFigureGrid label="Coûts directs">
            <KeyFigure label="Budget" value={euro(sum("budget"))} />
            <KeyFigure label="Main-d’œuvre" value={euro(sum("labor"))} />
            <KeyFigure label="Sous-traitance" value={euro(sum("supplier"))} />
            <KeyFigure label="Effet sur la marge" value={ready ? euro(sum("delta")) : "En attente"} />
          </KeyFigureGrid>
        </div>
        <RegisterTableScroll label="Coûts par affaire">
          <table className={REPORT} data-register="atelier">
            <thead>
              <tr>
                <th scope="col">Affaire</th>
                {["Budget", "Heures internes", "Main-d’œuvre", "Régie visée", "Coût retenu", "Effet marge"].map((label) => (
                  <th key={label} scope="col" data-figure>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.site.code}>
                  <th scope="row">{r.site.name}</th>
                  <td data-figure>{euro(r.budget)}</td>
                  <td data-figure>
                    {h(r.laborHours)} / {h(r.site.budget)}
                  </td>
                  <td data-figure>{euro(r.labor)}</td>
                  <td data-figure>{euro(r.supplier)}</td>
                  <td data-figure>{euro(r.labor + r.supplier)}</td>
                  <td data-figure className={r.pending ? undefined : r.delta < 0 ? "text-danger" : styles.good}>
                    {r.pending ? "En attente" : euro(r.delta)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={5} scope="row">
                  Total retenu
                </th>
                <td data-figure>{euro(sum("labor") + sum("supplier"))}</td>
                <td data-figure>{ready ? euro(sum("delta")) : "En attente"}</td>
              </tr>
            </tfoot>
          </table>
        </RegisterTableScroll>
      </RegisterCard>
    </div>
  );
}
