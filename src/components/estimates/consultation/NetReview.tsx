"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { formatEUR as money } from "@/lib/money";
import { formatDecimalInput as number } from "@/lib/numeric-input/parsers";
import { maxPriceValidTo } from "@/lib/catalogue/price-validity";
import { frenchDateOnly } from "@/lib/date-only";
import { previewTariffs, recordTariffs } from "@/lib/estimates/consultation/catalogue-actions";
import type { Article, Book, Tariff, evaluateOffer } from "@/lib/estimates/consultation/net-prices";
import type { Item, Need } from "@/lib/estimates/consultation/needs";
import { consultationCosts, costPatches } from "@/lib/estimates/consultation/costs";
import type { ApplyCosts } from "./ConsultationCosts";
import type { TableProps } from "./NetTable";
import css from "./NetTable.module.css";

export type Deal = {
  versionId: string;
  needs: Need[];
  items: readonly Item[];
  apply?: ApplyCosts;
  inline?: boolean;
  maxOperations: number;
  onClose: () => void;
};
type Picked = {
  index: number;
  col: number;
  product?: Article;
  old: number | null;
  offer: ReturnType<typeof evaluateOffer>;
};

export function NetReview({
  account,
  batch,
  book,
  ready,
  deal,
  editable,
  archive,
  close,
  selections,
  today,
}: TableProps & {
  account: string;
  book: Book;
  archive?: Tariff[];
  close: () => void;
  selections: Picked[];
}) {
  const [reuse, setReuse] = useState(false),
    [checked, setChecked] = useState<number[]>([]);
  const [pending, setPending] = useState(false),
    [receipt, setReceipt] = useState("");
  const [replace, setReplace] = useState<string[]>([]);
  const busy = useRef(false);
  const router = useRouter();
  const prices =
    archive ??
    selections.flatMap((p) =>
      (!deal || (reuse && checked.includes(p.index))) && p.offer.tariff ? [p.offer.tariff] : [],
    );
  const repeated = !archive && new Set(prices.map((t) => t.product)).size !== prices.length;
  const { data: preview, error } = useSWR(
    prices.length && !repeated ? ["review-consultation", account, prices, !!archive] : null,
    () => previewTariffs(account, prices, !archive),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const of = <R extends { product: string; supplier: string }>(list: R[] | undefined, t: Tariff | null) =>
    t ? list?.find((r) => r.product === t.product && r.supplier === t.supplier) : undefined;
  const conditions = (c: { transport: string | null; until: string | null }) => [
    c.transport === "included" ? "transport inclus" : c.transport ? "hors transport" : "",
    c.until ? "valable jusqu'au " + frenchDateOnly(c.until) : "",
  ];
  // An existing tariff of the same supplier, article and date is changed in place. It keeps what the offer leaves open.
  const replaces = (t: Tariff | null) => {
    const old = of(preview?.replaced, t),
      kept = of(preview?.kept, t);
    const changes = old && [money(old.cents) + " / " + old.unit, old.active ? "" : "tarif inactif", ...conditions(old)];
    // When a reference is validated, the row of the offer already gives the end date.
    const keeps = kept && (!archive || old) ? conditions({ ...kept, until: archive ? kept.until : null }) : [];
    return (
      <small className="block font-normal">
        {changes && <span className="block">Remplace {changes.filter(Boolean).join(", ")}</span>}
        {keeps.some(Boolean) && <span className="block">Conserve : {keeps.filter(Boolean).join(", ")}</span>}
      </small>
    );
  };
  const targets = deal
    ? batch.recipients.map((_, col) => {
        const selected = new Set(selections.filter((p) => p.col === col).flatMap((p) => batch.lines[p.index].lines));
        const { rows } = consultationCosts(batch, col, deal.needs, today);
        const matches = rows.filter((r) => selected.has(r.target.id));
        return { col, rows: matches.filter((r) => !r.identical), valid: matches.length === selected.size };
      })
    : [];
  const items = targets.flatMap((t) => t.rows),
    ids = items.map((r) => r.target.id);
  const invalid =
    !!deal &&
    (targets.some((t) => !t.valid) ||
      selections.some((p) => !batch.lines[p.index].lines.length) ||
      new Set(ids).size !== ids.length ||
      ids.length > deal.maxOperations);
  const handoff = deal?.inline;
  const conflict =
    !archive &&
    prices.some((t) => {
      const mode = book.articles.find((a) => a.id === t.product)?.transport;
      // An offer that says nothing takes the transport of its tariff, which only the preview knows.
      return mode && t.transport && mode !== t.transport;
    });
  const protectedRows = items.filter((r) => r.protected);
  const allowed =
    !conflict &&
    (handoff || protectedRows.every((r) => replace.includes(r.target.id))) &&
    editable &&
    !pending &&
    !receipt &&
    !repeated &&
    !error &&
    (!prices.length || !!preview) &&
    (!reuse || !!prices.length) &&
    !invalid;
  async function submit() {
    if (!allowed || busy.current) return;
    busy.current = true;
    setPending(true);
    let status = "";
    try {
      if (!(await ready())) throw new Error();
      if (deal && handoff) {
        router.push(
          "/dashboard/estimates/" +
            encodeURIComponent(deal.versionId) +
            "/edit?consultation=1&ecarts=1&tableau=1&reprise=" +
            encodeURIComponent(batch.created),
        );
        return;
      }
      if (deal && ids.length) {
        const entries = targets
          .filter((t) => t.rows.length)
          .map((t) =>
            costPatches(
              t.rows,
              new Set(t.rows.map((r) => r.target.id)),
              deal.items,
              deal.versionId,
              batch,
              t.col,
              batch.recipients[t.col].transport ? batch.recipients[t.col].transport === "included" : null,
            ),
          );
        if (entries.includes(null) || !deal.apply || !(await deal.apply(entries.flatMap((e) => e ?? []))))
          throw new Error();
        status = "Achats transmis au brouillon. ";
      }
      if (prices.length) {
        const result = await recordTariffs(account, prices, !archive, JSON.stringify(preview));
        status += "Tarifs archivés : " + result.archived + ". Références validées : " + result.applied + ".";
        if (!result.ok) {
          const article = book.articles.find((a) => a.id === result.product);
          status +=
            " Opération interrompue" +
            (article ? " sur " + (article.reference || article.designation) : "") +
            ". Vérifiez les tarifs et les références avant de reprendre.";
        }
      }
      setReceipt(status || "Les prix du devis sont déjà à jour.");
    } catch {
      setReceipt(status + "Validation non confirmée. Relisez le devis et les tarifs avant de reprendre.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <section className={css.sheet}>
      <div className={css.body}>
        <div className={css.toolbar}>
          <h3>{archive ? "Archiver les tarifs" : deal ? "Prix d'achat du devis" : "Prix de référence à valider"}</h3>
          <Button type="button" disabled={pending} variant="outline" onClick={close}>
            {receipt ? "Retour" : "Modifier les choix"}
          </Button>
        </div>
        {archive ? (
          <>
            <p>
              Les offres admissibles, même non retenues, seront ajoutées aux tarifs. Les prix de référence restent
              inchangés.
            </p>
            {archive.map((t) => (
              <div key={t.product + t.supplier} className={css.row}>
                <span>
                  {book.articles.find((a) => a.id === t.product)?.reference} -{" "}
                  {book.sellers.find((s) => s.id === t.supplier)?.name} - {t.sku}
                </span>
                <b>
                  {money(t.net)} / {t.unit}
                  {replaces(t)}
                </b>
              </div>
            ))}
          </>
        ) : (
          <>
            {selections.map((p) => {
              const l = batch.lines[p.index],
                r = batch.recipients[p.col];
              return (
                <div key={l.key} className={css.row}>
                  <span>
                    <b>{l.title}</b> <span className={css.code}>{p.product?.reference}</span>
                    <small className="block">
                      {[
                        r.supplier,
                        p.offer.sku,
                        r.reference,
                        frenchDateOnly(r.date),
                        r.validUntil
                          ? "Valable jusqu'au " + frenchDateOnly(r.validUntil)
                          : p.offer.tariff
                            ? "Catalogue jusqu'au " + frenchDateOnly(of(preview?.kept, p.offer.tariff)?.until ?? maxPriceValidTo(r.date))
                            : "",
                        r.transport === "included" ? "Port inclus" : r.transport === "excluded" ? "Hors transport" : "",
                        r.articles[p.index].pack ? "Lot de " + number(p.offer.pack) + " " + l.unit : "",
                      ]
                        .filter(Boolean)
                        .join(" - ")}
                    </small>
                  </span>
                  <span>
                    {number(l.quantity)} {l.unit}
                  </span>
                  <b>
                    {p.old === null ? "-" : money(p.old)} → {money(p.offer.net!)} / {l.unit}
                    {!deal && replaces(p.offer.tariff)}
                  </b>
                </div>
              );
            })}
          </>
        )}
        {!handoff && !!protectedRows.length && (
          <>
            <h3>Prix manuels ou sans origine confirmée</h3>
            {protectedRows.map((r) => (
              <label key={r.target.id} className={css.row}>
                <span>
                  <input
                    type="checkbox"
                    disabled={pending || !!receipt}
                    checked={replace.includes(r.target.id)}
                    onChange={(e) =>
                      setReplace(
                        e.target.checked ? [...replace, r.target.id] : replace.filter((id) => id !== r.target.id),
                      )
                    }
                  />
                  Remplacer le prix de {[...r.target.path, r.target.title].join(" / ")}
                </span>
                <b>
                  {money(r.old)} → {money(r.price)}
                </b>
              </label>
            ))}
          </>
        )}
        {conflict && (
          <p role="alert">
            Le transport doit correspondre à la référence actuelle de l&apos;article. Vérifiez les conditions de l&apos;offre.
          </p>
        )}
        {deal && book.admin && !handoff && (
          <>
            <label>
              <input
                type="checkbox"
                checked={reuse}
                disabled={pending || !!receipt}
                onChange={(e) => {
                  setReuse(e.target.checked);
                  setChecked([]);
                }}
              />{" "}
              Enregistrer également dans le catalogue
            </label>
            {reuse &&
              selections.map((p) => (
                <label key={p.index} className={css.row}>
                  <span>
                    <input
                      type="checkbox"
                      disabled={!p.offer.tariff || pending || !!receipt}
                      checked={checked.includes(p.index)}
                      onChange={(e) =>
                        setChecked(e.target.checked ? [...checked, p.index] : checked.filter((i) => i !== p.index))
                      }
                    />
                    {p.product?.reference} - {batch.lines[p.index].title}
                  </span>
                  {p.offer.tariff ? (
                    <b>
                      {p.product?.price != null ? money(p.product.price) : "-"} → {money(p.offer.net!)}
                      {replaces(p.offer.tariff)}
                    </b>
                  ) : (
                    p.offer.reason
                  )}
                </label>
              ))}
          </>
        )}
        {handoff && (
          <p className={css.note}>
            Dans le chiffrage, vérifiez les lignes retenues et choisissez les tarifs à conserver dans le catalogue.
          </p>
        )}
        {preview && !archive && (
          <>
            <h3>Coût direct des ouvrages ({preview.impact.length})</h3>
            {preview.impact.map((a) => (
              <div className={css.row} key={a.id}>
                <span>
                  {a.name} - {a.direct ? "Direct" : "Indirect"}
                </span>
                <b>
                  {money(a.before)} → {money(a.after)}
                </b>
              </div>
            ))}
            <p className={css.hint}>
              Aperçu du coût enregistré, aux coefficients actuels. Les contrôles de prix concernés seront à revoir. Les
              devis existants ne sont pas recalculés par le catalogue.
            </p>
          </>
        )}
        {repeated && <p role="alert">Choisissez une seule référence par article.</p>}
        {!!error && (
          <p role="alert">
            Prévisualisation impossible. Vérifiez les références, les dates, les unités, le transport et les droits de
            validation.
          </p>
        )}
        {invalid && (
          <p role="alert">Certaines lignes requièrent un rapprochement. Utilisez « Kits et prix » pour les examiner.</p>
        )}
        {receipt ? (
          <p className={css.note} role="status">
            {receipt}
          </p>
        ) : (
          <div className={css.actions}>
            <Button type="button" disabled={!allowed} onClick={() => void submit()}>
              {pending
                ? "Vérification…"
                : archive
                  ? "Confirmer l'archivage"
                  : handoff
                    ? "Ouvrir le chiffrage pour valider"
                    : deal
                      ? reuse
                        ? "Appliquer au devis et valider les références"
                        : "Appliquer au brouillon"
                      : "Valider les références et actualiser les ouvrages"}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
