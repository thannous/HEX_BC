import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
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

type TicketProps = { week: Week; openTicket: (t: Ticket) => void };
function ExportButton({ week, kind }: { week: Week; kind: "paie" | "regie" }) {
  const csv = exportCsv(week, kind);
  return (
    <Button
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
      <section className={styles.panel}>
        <h2 className="typo-h3">Relevés des salariés</h2>
        {!pending.length && (
          <p className={styles.good}>Les relevés des 42 salariés sont prêts pour la prépaie.</p>
        )}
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
              <Button onClick={() => openDay(person, day)}>{s.parts.length ? "Contrôler" : "Compléter"}</Button>
            </div>
          );
        })}
      </section>
      <section className={styles.panel}>
        <h2 className="typo-h3">Interventions en régie</h2>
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
              <span className={accepted(t) ? styles.good : styles.warn}>{tickLabels[t.stage]}</span>
              <Button variant="outline" onClick={() => openTicket(t)}>
                Ouvrir le bon
              </Button>
            </div>
          );
        })}
      </section>
      <section className={styles.panel}>
        <h2 className="typo-h3">Chevauchements et heures non affectées</h2>
        <small>
          Hypothèses de l’aperçu · journée de 8 h à 12 h puis de 13 h à 16 h, absence partielle placée en fin de
          journée.
        </small>
        {!groups.size && <p className={styles.good}>Aucun chevauchement ni heure non affectée dans le planning.</p>}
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
      </section>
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
        {week.tickets.map((item) => (
          <Button variant="outline" key={item.ref} aria-pressed={t === item} onClick={() => openTicket(item)}>
            {item.team} · {tickLabels[item.stage]}
          </Button>
        ))}
        <ExportButton kind="regie" week={week} />
      </div>
      <section className={styles.panel}>
        <small>
          {t.ref} · V{t.disputed && !added ? 2 : 1} · Contrat {t.contract} · Plafond {h(t.limit)}
        </small>
        <h2 className="typo-h3">
          {sites[t.site].name} · {t.work}
        </h2>
        <div className={styles.scroll}>
          <table className={styles.report}>
            <thead>
              <tr>
                <th>Intervenant</th>
                {days.map((d) => (
                  <th key={d}>{d}</th>
                ))}
                <th>Constaté</th>
                <th>Au bon</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p, i) => {
                const n = total(p.shifts, (s) => s.present);
                return (
                  <tr key={p.id}>
                    <th>{p.name}</th>
                    {p.shifts.map((s, j) => (
                      <td key={j}>{s.present ? h(s.present) : "Annulé"}</td>
                    ))}
                    <td>{h(n)}</td>
                    <td>{h(n + (i === 0 ? added : 0))}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                {byDay.map((n, j) => (
                  <td key={j}>{h(n)}</td>
                ))}
                <td>{h(observed)}</td>
                <td>{h(claimed)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {added ? (
          <p className={styles.warn}>
            Lina Vasseur · 8 h déclarées mercredi pour 7 h constatées. Écart de 50 € HT à corriger avant le visa.
          </p>
        ) : (
          <p>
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
        <div className={styles.row}>
          <p>
            {t.stage === "matched"
              ? "Facture " + t.invoice + " rapprochée · coût inchangé."
              : "Simulation locale · aucun envoi au prestataire."}
          </p>
          <Button disabled={t.stage === "matched"} onClick={step}>
            {tickAction[t.stage]}
          </Button>
        </div>
      </section>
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
        <th>{name}</th>
        <td>{h(present)}</td>
        <td>{h(allocated - depot)}</td>
        <td>{h(depot)}</td>
        <td>{h(absence)}</td>
        <td>{group.some((p) => p.shifts.some((s) => s.pending)) ? "À traiter" : "Prêt"}</td>
      </tr>
    );
  }
  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        <h2 className="typo-h3">Prépaie des {people.length} salariés</h2>
        <ExportButton kind="paie" week={week} />
      </div>
      {pending > 0 && (
        <p className={styles.warn}>
          Export suspendu jusqu’à validation de chaque journée.{" "}
          <Button variant="link" onClick={review}>
            Contrôler les relevés
          </Button>
        </p>
      )}
      <div className={styles.scroll}>
        <table className={styles.report}>
          <thead>
            <tr>
              <th>Équipe</th>
              <th>Présence</th>
              <th>Chantier</th>
              <th>Dépôt</th>
              <th>Absence</th>
              <th>Contrôle</th>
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
      </div>
      <p>Les 8 intervenants en régie restent hors prépaie. Le visa des bons ne bloque pas cet export fictif.</p>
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
      <h2 className="typo-h3">Coûts directs par affaire · HT</h2>
      <div className={styles.summary}>
        <span>
          Budget <b>{euro(sum("budget"))}</b>
        </span>
        <span>
          Main-d’œuvre <b>{euro(sum("labor"))}</b>
        </span>
        <span>
          Sous-traitance <b>{euro(sum("supplier"))}</b>
        </span>
        <span>
          Effet sur la marge <b>{ready ? euro(sum("delta")) : "En attente"}</b>
        </span>
      </div>
      {!ready && (
        <p className={styles.warn}>
          Montants provisoires. Seuls les derniers relevés validés et les bons visés entrent dans le coût.
        </p>
      )}
      <div className={styles.scroll}>
        <table className={styles.report}>
          <thead>
            <tr>
              <th>Affaire</th>
              <th>Budget</th>
              <th>Heures internes</th>
              <th>Main-d’œuvre</th>
              <th>Régie visée</th>
              <th>Coût retenu</th>
              <th>Effet marge</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.site.code}>
                <th>{r.site.name}</th>
                <td>{euro(r.budget)}</td>
                <td>
                  {h(r.laborHours)} / {h(r.site.budget)}
                </td>
                <td>{euro(r.labor)}</td>
                <td>{euro(r.supplier)}</td>
                <td>{euro(r.labor + r.supplier)}</td>
                <td className={r.pending ? "" : r.delta < 0 ? styles.warn : styles.good}>
                  {r.pending ? "En attente" : euro(r.delta)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={5}>Total retenu</th>
              <td>{euro(sum("labor") + sum("supplier"))}</td>
              <td>{ready ? euro(sum("delta")) : "En attente"}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p>
        Hypothèses fictives · {euro(rate)}/h en interne, tarif contractuel en régie, prix de vente et autres coûts
        constants. Le dépôt représente {h(depot)} soit {euro(depot * rate)} hors marge directe.
      </p>
    </div>
  );
}
