"use client";

import Image from "next/image";
import Link from "next/link";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { PurchaseOrderDocumentProps } from "@/components/PurchaseOrderDocument";
import { normalizeDocumentIssuerDisplay } from "@/lib/documents/issuer-display";
import { formatEUR } from "@/lib/money";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { formatOrderDay } from "@/lib/purchase-orders/lifecycle";
import { PURCHASE_ORDER_AMOUNT_LINE_DESIGNATIONS, PURCHASE_ORDER_DELIVERY_MODE_LABELS } from "@/lib/purchase-orders/line-kinds";
import { formatLotPrice, signedLineAmount } from "@/lib/purchase-orders/order-lines";
import { formatOrderQuantity } from "@/lib/purchase-orders/quantities";
import { companyLines, priceUnitNote } from "@/lib/purchase-orders/template-display";
import type { OrderTemplate } from "@/lib/purchase-orders/templates";
import styles from "./OrderSheetV1.module.css";

type Props = PurchaseOrderDocumentProps & { template: OrderTemplate };

export function OrderBrand({ company }: { company: OrderTemplate["company"] }) {
  return (
    <div className={styles.brand}>
      {company.logo ? (
        <Image src={company.logo === "hydro-v1" ? "/order-hydro-v1.jpg" : company.logo}
          alt={company.name} width={190} height={85} unoptimized loading="eager" />
      ) : <strong>{company.name}</strong>}
      <div>{company.address && <div>{company.address}</div>}{company.phone}</div>
    </div>
  );
}

function Heading(p: Props) {
  const { supplier, deliverySite: site, expectedDeliveryDate: date, deliveryMode: mode } = p;
  const issuer = normalizeDocumentIssuerDisplay(p);
  return (
    <>
      <OrderBrand company={p.template.company} />
      <div className={styles.heading}>
        <div>
          <small>Émis par</small>
          <strong>{issuer.displayName}</strong>
          <div>{issuer.displayRole}</div><div>{p.issuerPhone}</div><div>{issuer.displayEmail}</div>
          <div>Le {formatOrderDay(p.orderDate)}</div>
        </div>
        <div><h2>Bon de commande</h2><b>Réf. {p.reference}</b></div>
      </div>
      <div className={styles.parties}>
        <div>
          <h3>Fournisseur</h3>
          <strong>{supplier?.name || "Non renseigné"}</strong>
          <div>{supplier?.address}</div><div>{supplier?.postal_code} {supplier?.city}</div>
          <p>{supplier?.contact_name}</p><div>{supplier?.phone}</div><div>{supplier?.email}</div>
        </div>
        <div>
          <h3>Livraison</h3>
          <div><b>{date === "TBD" ? "À déterminer" : formatOrderDay(date) || "Non définie"}</b></div>
          {p.affaire && <div>Affaire : {p.affaire.name}</div>}
          {site ? <>
            <strong>{[site.project_code, site.name].filter(Boolean).join(" - ")}</strong>
            <div className="whitespace-pre-line">{site.address}</div><div>{site.postal_code} {site.city}</div>
            <p>{[site.contact_name, site.contact_phone].filter(Boolean).join(" - ")}</p>
          </> : mode && <>
            <strong>{PURCHASE_ORDER_DELIVERY_MODE_LABELS[mode]}</strong>
            {mode === "site" && <div>{p.affaire?.address}</div>}
          </>}
        </div>
      </div>
      {p.notes && <div className={styles.notes}><small>Instructions complémentaires</small><p>{p.notes}</p></div>}
    </>
  );
}

function Totals(p: Props) {
  return (
    <div className={styles.end}>
      {p.template.model.layout === "visa" && (
        <div className={styles.visa}><b>Accord du fournisseur</b><span>Date</span><span>Nom et signature</span></div>
      )}
      <div className={styles.summary}>
        <div><h3>Confirmation de commande</h3>{p.template.model.message}</div>
        <div>
          <div><span>Total HT</span><strong>{formatEUR(p.totalHtCents)}</strong></div>
          <div><span>TVA</span><span>{formatEUR(p.totalTaxCents)}</span></div>
          <div><span>Total TTC</span><b>{formatEUR(p.totalTtcCents)}</b></div>
        </div>
      </div>
    </div>
  );
}

/** Row boundaries, measured in the same fixed-width boxes as the printed sheets.
 * Keep the totals with up to three final lines, even when the table itself fits. */
export function pageEnds(rows: number[], first: number, rest: number, summary: number) {
  const ends: number[] = [];
  let i = 0;
  let remaining = rows.reduce((a, b) => a + b, 0);
  while (i < rows.length) {
    let room = ends.length ? rest : first;
    if (remaining + summary <= room) break;
    // A tall heading can leave room for the line but not its totals. In that
    // case move both, without printing an empty table on the first sheet.
    if (!ends.length && (rows[i] > room || (i === rows.length - 1 && remaining + summary <= rest))) {
      ends.push(0);
      continue;
    }
    if (i === rows.length - 1) {
      // Even on a continuation sheet this line cannot share the summary.
      return [...ends, rows.length, rows.length];
    }
    const start = i;
    const limit = rows.length - Math.min(3, rows.length - start - 1);
    while (i < limit && rows[i] <= room) {
      room -= rows[i];
      remaining -= rows[i++];
    }
    if (i === start) { remaining -= rows[i++]; }
    ends.push(i);
  }
  return [...ends, rows.length];
}

export function OrderSheetV1(p: Props) {
  const { template: { company, model }, items } = p;
  const root = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState<number[]>([]);
  const short = items.length <= 2 && model.layout !== "compact";
  useLayoutEffect(() => {
    const node = root.current!;
    const measure = () => {
      const first = node.querySelector("[data-order-table-start]")!;
      const sheet = node.querySelector("section")!;
      const height = (el: Element) => el.getBoundingClientRect().height;
      const footer = height(node.querySelector("footer")!);
      const tableHead = height(node.querySelector("thead")!);
      const heading = first.getBoundingClientRect().top - sheet.getBoundingClientRect().top + tableHead;
      const rows = Array.from(node.querySelectorAll("tbody tr"), height);
      // A4 height less bottom inset, footer and a small rounding allowance.
      const usable = 296.8 * 96 / 25.4 - 28 - footer;
      const rest = usable - 32 - 56 - tableHead;
      const next = pageEnds(rows, usable - heading, rest, height(node.querySelector(`.${styles.end}`)!));
      setEnds(old => old.join() === next.join() ? old : next);
    };
    measure();
    void document.fonts?.ready.then(() => { if (node.isConnected) measure(); });
    window.addEventListener("beforeprint", measure);
    return () => window.removeEventListener("beforeprint", measure);
  }, [p]);

  const pages = ends.at(-1) === items.length ? ends : [items.length];
  const colors = { "--ink": model.ink, "--accent": model.accent } as CSSProperties;
  return (
    <div className={styles.sheets} ref={root} style={colors} data-short={short} data-layout={model.layout}>
      {pages.map((end, index) => (
        <section key={index}>
          {index === 0 ? <Heading {...p} /> : (
            <div className={styles.continued}><strong>Bon de commande</strong>{p.supplier?.name}<b>Réf. {p.reference}</b></div>
          )}
          {index === 0 && <div data-order-table-start="" />}
          {(items.length === 0 || end > (pages[index - 1] ?? 0)) && <table>
            <thead><tr><th>Désignation</th><th>Qté</th><th>Unité</th><th>P.U. HT</th><th>TVA (%)</th><th>Total HT</th></tr></thead>
            <tbody>{items.slice(pages[index - 1] ?? 0, end).map(item => {
              const amount = item.lineKind && item.lineKind !== "article" ? item.lineKind : null;
              const basis = !amount && priceUnitNote(item);
              const kind = amount && PURCHASE_ORDER_AMOUNT_LINE_DESIGNATIONS[amount];
              return (
                <tr key={item.key}>
                  <td>
                    {kind && <b>{kind}</b>}
                    {item.designation !== kind && <span>{kind ? " - " : ""}{item.designation || item.reference}</span>}
                    {item.reference && item.designation && <div>Réf. {item.reference}</div>}
                    {item.origin && <Link className="no-print block underline" href={item.origin.href}>{item.origin.label}</Link>}
                    {item.imputation && <div className="no-print">{item.imputation.replaceAll(" · ", " - ")}</div>}
                  </td>
                  <td>{!amount && formatOrderQuantity(item.quantity)}</td>
                  <td>{!amount && (item.unit || "À confirmer")}</td>
                  <td>
                    {!amount && formatLotPrice(item.unitPriceHtCents, item.pricePer)}
                    {basis && <div>{basis}</div>}
                  </td>
                  <td>{item.taxRateBp != null && `${formatDecimalInput(item.taxRateBp / 100)} %`}</td>
                  <td>{formatEUR(signedLineAmount(item.lineTotalHtCents, item.lineKind))}</td>
                </tr>
              );
            })}</tbody>
          </table>}
          {index === pages.length - 1 && <Totals {...p} />}
          <footer>
            {companyLines(company).map((line, i) => <div key={i}>{line}</div>)}
            <b>Page {index + 1} sur {pages.length}</b>
          </footer>
        </section>
      ))}
    </div>
  );
}
