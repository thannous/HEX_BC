import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { sum } from "@/lib/finance/metrics";
import { formatDay } from "@/lib/format/fr";
import {
  date,
  eur,
  Explain,
  Figure,
  Figures,
  muted,
  Panel,
  num,
  releaseNames,
  stateNames,
  Table,
  type View,
} from "./shared";

function Tracking({ numbers, id }: { numbers: View["numbers"]; id: string }) {
  const row = numbers[id];
  if (!row) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      {[row.SIT, row.FAC, row.AVO, row.project && "Aff. " + row.project, row.customer && "Client " + row.customer]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

const releaseTones = { watch: "warning", blocked: "danger", confirmed: "info", released: "success" } as const;

/** An issued invoice reads by what its client owes: paid, late, or simply issued. */
function InvoiceState({ invoice: i }: { invoice: View["metrics"]["invoices"][number] }) {
  if (i.state !== "draft" && !i.outstanding)
    return (
      <Badge size="sm" variant="success">
        Soldée
      </Badge>
    );
  const late = i.overdue && i.state === "issued";
  return (
    <Badge size="sm" variant={late || i.state === "dispute" ? "danger" : i.state === "issued" ? "info" : "neutral"}>
      {late ? "En retard" : stateNames[i.state]}
    </Badge>
  );
}

export function Invoices({ metrics: m, plan, edit, numbers }: View) {
  const credited = sum(m.credits, (c) => c.value);
  const source = "Situations, factures et avoirs saisis dans Finance au " + date(plan.company.day, true) + ".";
  const invoice = (id: string) => edit({ kind: "invoices", item: plan.invoices.find((i) => i.id === id) });
  const open = sum(m.open, (i) => i.outstanding);
  const draft = sum(m.drafts, (i) => i.ht);
  const overdue = sum(m.late, (i) => i.outstanding);
  return (
    <>
      <Figures>
        <Figure
          label="À facturer HT"
          value={eur(draft)}
          note={m.drafts.length + (m.drafts.length === 1 ? " situation" : " situations")}
          help={{
            meaning: "Travaux à facturer, exclus de la prévision de trésorerie.",
            formula: "Somme des montants HT au statut « À facturer ».",
            source,
          }}
        />
        <Figure
          label="Reste à encaisser"
          value={eur(open)}
          note="Net des retenues, règlements et avoirs"
          help={{
            meaning: "Créances sur les factures émises, y compris les litiges.",
            formula: "Total TTC émis − retenues − règlements reçus − avoirs imputés.",
            detail:
              eur(sum(m.issued, (i) => i.gross)) +
              " − " +
              eur(sum(m.issued, (i) => i.retained)) +
              " − " +
              eur(sum(m.issued, (i) => i.paid)) +
              " − " +
              eur(credited),
            source,
          }}
        />
        <Figure
          label="Dont en retard"
          value={eur(overdue)}
          note={
            eur(
              sum(
                m.late.filter((i) => i.state === "dispute"),
                (i) => i.outstanding,
              ),
            ) + " en litige"
          }
          alert={overdue > 0}
          help={{
            meaning: "Créances non soldées après leur échéance contractuelle.",
            formula:
              "Somme des restes à encaisser dont l’échéance précède la date de situation, même en cas de litige.",
            source,
          }}
        />
      </Figures>
      <Panel
        title="Situations, factures et avoirs"
        help={{
          meaning:
            "Le numéro de suivi interne identifie la pièce dans Finance. Conservez la référence d’origine du document comptable.",
          formula:
            "Après activation dans Nomenclature, chaque série suit le format entreprise – série – AAMM – compteur annuel. La situation SIT reste attachée à la facture FAC. Un avoir AVO s’impute sur son solde.",
          detail:
            "L’enregistrement réserve un numéro. Les modifications conservent ce numéro et les codes de l’affaire et du client. L’exemple utilise des numéros fictifs.",
          source: "Administration · Nomenclature · Numérotation",
        }}
        actions={
          <Button variant="outline" onClick={() => edit({ kind: "invoices" })}>
            Ajouter une situation
          </Button>
        }
      >
        <p className={muted}>
          Finance n’émet aucun document. La prévision retient les factures émises, hors litige, avec un
          encaissement à venir.
        </p>
        {m.invoices.length > 0 && (
          <Table
            title="Factures clients"
            headers={[
              "Affaire et référence",
              "État",
              { label: "HT", figure: true },
              { label: "Net à payer", figure: true },
              { label: "Solde", figure: true },
              // Clear of the balance, which ends where the date starts.
              { label: "Échéance", className: "ps-6" },
              "Prévu le",
              "Avoirs",
            ]}
          >
            {m.invoices.map((i) => (
              <tr key={i.id}>
                <th scope="row">
                  <Button variant="link" onClick={() => invoice(i.id)}>
                    {i.name} · {i.reference}
                  </Button>
                  <Tracking numbers={numbers} id={i.id} />
                </th>
                <td>
                  <InvoiceState invoice={i} />
                </td>
                <td data-figure>{eur(i.ht)}</td>
                <td data-figure>
                  <span className="inline-flex items-center gap-1">
                    {eur(i.net)}
                    <Explain
                      size="sm"
                      title={"Net à payer · " + i.reference}
                      meaning="Montant initial dû par le client avant déduction des règlements et des avoirs."
                      formula="HT + TVA − retenue sur le TTC. Chaque montant est arrondi au centime."
                      detail={
                        eur(i.ht) +
                        " + " +
                        eur(i.tax) +
                        " de TVA (" +
                        num(i.vat / 100) +
                        " %" +
                        ") − " +
                        eur(i.retained) +
                        " de retenue (" +
                        num(i.retention / 100) +
                        " %" +
                        ") = " +
                        eur(i.net) +
                        ". Reçu · " +
                        eur(i.paid) +
                        (i.credited
                          ? " · Avoirs imputés · " + eur(i.credited) + " · Solde · " + eur(i.outstanding)
                          : "")
                      }
                      source={source}
                    />
                  </span>
                </td>
                <td data-figure>{i.state === "draft" ? "—" : eur(i.outstanding)}</td>
                <td className="typo-data ps-6">{formatDay(i.due)}</td>
                <td className="typo-data">{m.expected.some((e) => e.id === i.id) ? formatDay(i.expected) : "—"}</td>
                <td>
                  {i.state === "draft" ? (
                    "—"
                  ) : (
                    <>
                      {m.credits
                        .filter((c) => c.invoiceId === i.id)
                        .map((c) => (
                          <div key={c.id}>
                            <Button
                              variant="link"
                              onClick={() => edit({ kind: "credits", invoiceId: i.id, item: c })}
                            >
                              {c.reference} · {eur(c.value)}
                            </Button>
                            <Tracking numbers={numbers} id={c.id} />
                          </div>
                        ))}
                      {i.outstanding > 0 && (
                        <Button
                          variant="link"
                          aria-label={"Ajouter un avoir · " + i.reference}
                          onClick={() => edit({ kind: "credits", invoiceId: i.id })}
                        >
                          Ajouter un avoir
                        </Button>
                      )}
                      {!i.outstanding && !i.credited && "—"}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </>
  );
}

export function Guarantees({ metrics: m, plan, edit, numbers }: View) {
  const source = "Retenues sur factures émises et garanties ajoutées manuellement.";
  const confirmed = m.retained.filter(
    (g) => g.release === "confirmed" && g.releaseDay && g.releaseDay > plan.company.day,
  );
  return (
    <>
      <Figures>
        <Figure
          label="Retenues immobilisées"
          value={eur(sum(m.retained, (g) => g.value))}
          note={m.retained.length + (m.retained.length === 1 ? " retenue en cours" : " retenues en cours")}
          help={{
            meaning: "Sommes retenues par les clients qui restent à récupérer.",
            formula: "Retenues facturées et historiques, hors montants libérés et cautions.",
            source,
          }}
        />
        <Figure
          label="Restitutions prévues"
          value={eur(sum(confirmed, (g) => g.value))}
          note="Confirmées et datées"
          help={{
            meaning: "Restitutions qui disposent d’une date confirmée.",
            formula:
              "Somme des retenues confirmées après la date de situation. Seules celles à 91 jours ou moins figurent dans la prévision.",
            source,
          }}
        />
        <Figure
          label="Cautions en cours"
          value={eur(sum(m.bonds, (g) => g.value))}
          note="Hors trésorerie"
          help={{
            meaning: "Engagements par signature en cours auprès des banques.",
            formula: "Somme des cautions non libérées. Une levée de caution ne constitue pas un encaissement.",
            source,
          }}
        />
      </Figures>
      <Panel
        title="Retenues et cautions"
        actions={
          <Button variant="outline" onClick={() => edit({ kind: "guarantees" })}>
            Ajouter une garantie
          </Button>
        }
      >
        <p className={muted}>
          Une retenue liée à une facture se modifie sur la facture. Vérifiez au contrat les réserves et la date de
          libération.
        </p>
        {m.guarantees.length > 0 && (
          <Table title="Garanties" headers={["Affaire", "Nature", { label: "Montant", figure: true }, { label: "Libération", className: "ps-6" }, "Date", "Origine"]}>
            {m.guarantees.map((g) => {
              const i = plan.invoices.find((row) => row.id === g.id);
              return (
                <tr key={g.id}>
                  <th scope="row">
                    <Button
                      variant="link"
                      onClick={() => edit(i ? { kind: "invoices", item: i } : { kind: "guarantees", item: g })}
                    >
                      {g.name} · {g.reference}
                    </Button>
                  </th>
                  <td>{g.kind === "retention" ? "Retenue" : "Caution"}</td>
                  <td data-figure>{eur(g.value)}</td>
                  <td className="ps-6">
                    <Badge size="sm" variant={releaseTones[g.release]}>
                      {releaseNames[g.release]}
                    </Badge>
                  </td>
                  <td className="typo-data">{formatDay(g.releaseDay)}</td>
                  <td>
                    {i ? "Facture" : "Saisie"}
                    <Tracking numbers={numbers} id={g.id} />
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Panel>
    </>
  );
}
