"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { Circle, CircleCheck, LockKeyhole, Pencil, Plus } from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { maxPriceValidTo } from "@/lib/catalogue/price-validity";
import { formatEUR as money } from "@/lib/money";
import { formatDecimalInput as number } from "@/lib/numeric-input/parsers";
import { offerCents, quantityOf, withRecipientFields, type Batch } from "@/lib/estimates/consultation/drafts";
import {
  comparisonTotals,
  estimatePrice,
  evaluateOffer,
  productOf,
  sellerFor,
  type Book,
} from "@/lib/estimates/consultation/net-prices";
import { loadBook } from "@/lib/estimates/consultation/catalogue-actions";
import { foldText } from "@/lib/text/fold";
import { NetReview, type Deal } from "./NetReview";
import css from "./NetTable.module.css";

export type TableProps = {
  scope: string;
  batch: Batch;
  today: string;
  editable: boolean;
  update: (next: Batch) => void;
  ready: () => Promise<boolean>;
  deal?: Deal;
};
type Edit = { row: number; col: number };
const fold = (s: string) => foldText(s).replace(/[^a-z0-9]/g, "");
export const diff = (n: number) => (
  <b className={n < 0 ? css.gain : n > 0 ? css.warn : ""}>
    {n > 0 ? "+" : ""}
    {money(n)}
  </b>
);

export function NetTable(props: TableProps) {
  const { scope, batch, deal } = props;
  const ids = [...new Set(batch.lines.flatMap((l) => productOf(l, deal?.needs) ?? []))];
  const account = scope.split("/").slice(0, 2).join("/");
  const book = useSWR(["consultation-book", account, ids], () => loadBook(account, ids), { revalidateOnFocus: false });
  if (book.error)
    return (
      <p role="alert">
        Lecture du catalogue impossible.{" "}
        <Button type="button" onClick={() => void book.mutate()}>
          Réessayer
        </Button>
      </p>
    );
  return book.data ? (
    <Matrix {...props} account={account} book={book.data} refresh={() => void book.mutate()} />
  ) : (
    <p role="status">Lecture des références internes…</p>
  );
}

function Matrix(props: TableProps & { account: string; book: Book; refresh: () => void }) {
  const { batch, book, editable, deal, update, today } = props;
  const [query, search] = useState(""),
    [filter, show] = useState(0);
  const [edit, open] = useState<Edit>(),
    [review, setReview] = useState<"prices" | "archive">();
  const needs = deal?.needs;
  const rows = useMemo(
    () =>
      batch.lines.map((l, i) => {
        const offers = batch.recipients.map((_, j) => evaluateOffer(batch, i, j, book, today, needs));
        const col = batch.recipients.findIndex((r, j) => r.articles[i].retained && !offers[j].issue);
        const p = offers[0]?.product;
        const old = needs ? estimatePrice(needs.find((n) => n.key === l.key)) : (p?.price ?? null);
        return { i, l, p, col, offers, old, net: col >= 0 ? offers[col].net : null };
      }),
    [batch, book, today, needs],
  );
  const retained = rows.filter((r) => r.col >= 0);
  const totals = comparisonTotals(retained.map((r) => ({ old: r.old, net: r.net!, quantity: r.l.quantity })));
  const archive = rows.flatMap((r) => r.offers.flatMap((o) => o.tariff ?? []));
  const needle = fold(query);
  const results = rows.filter(
    ({ i, l, p, offers }) =>
      !query ||
      [
        l.title,
        l.details,
        p?.reference,
        p?.designation,
        ...offers.flatMap((o, j) => [o.sku, batch.recipients[j].articles[i].articleName]),
      ].some((t) => t && fold(t).includes(needle)),
  );
  const chosen = results.filter((r) => r.col >= 0).length;
  function choose(i: number, j: number) {
    update({
      ...batch,
      recipients: batch.recipients.map((r, k) => ({
        ...r,
        articles: r.articles.map((a, n) => (n === i ? { ...a, retained: j === k && !a.retained } : a)),
      })),
    });
  }
  if (review)
    return (
      <NetReview
        {...props}
        archive={review === "archive" ? archive : undefined}
        selections={retained.map((r) => ({ index: r.i, col: r.col, product: r.p, old: r.old, offer: r.offers[r.col] }))}
        close={() => {
          props.refresh();
          setReview(undefined);
        }}
      />
    );
  return (
    <section className={css.sheet} aria-label="Comparatif des prix nets">
      <div className={css.toolbar}>
        <Input
          type="search"
          aria-label="Filtrer les offres"
          placeholder="Article, code ou réf. fournisseur"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className={css.tabs}>
          {["Tous", "À choisir", "Retenus"].map((name, i) => (
            <Button variant="ghost" type="button" key={name} aria-pressed={filter === i} onClick={() => show(i)}>
              {name}
              <span>{[results.length, results.length - chosen, chosen][i]}</span>
            </Button>
          ))}
        </div>
        <span className={css.hint}>Prix nets HT - {deal ? "Devis" : "Catalogue"}</span>
      </div>
      <div className={css.scroll} tabIndex={0} role="region" aria-label="Prix nets par fournisseur">
        <table className={css.grid} style={{ minWidth: Math.max(655, 355 + batch.recipients.length * 148) }}>
          <thead>
            <tr>
              <th scope="col">
                Article<small>Code interne</small>
              </th>
              <th className={css.qty}>Qté</th>
              <th className={css.old}>
                {deal ? "Devis" : "Actuel"}
                <small>PU HT</small>
              </th>
              {batch.recipients.map((r) => (
                <th key={r.supplier} className={css.vendor}>
                  {r.supplier}
                  <small>
                    {r.articles.filter((a) => !a.excluded && offerCents(a.price)).length} /{" "}
                    {r.articles.filter((a) => !a.excluded).length} prix reçus
                  </small>
                </th>
              ))}
              <th className={css.diff}>
                Écart<small>par unité</small>
              </th>
            </tr>
          </thead>
          <tbody>
            {results
              .filter((r) => !filter || (filter === 1 ? r.col < 0 : r.col >= 0))
              .map(({ i, l, p, col, offers, old, net }) => (
                <tr key={l.key}>
                  <th scope="row">
                    {l.title}
                    <small>
                      <span className={css.code}>{p?.reference || "Sans code"}</span>
                      {l.details ? " - " + l.details : ""}
                    </small>
                  </th>
                  <td className={css.qty}>
                    {number(l.quantity)} {l.unit}
                  </td>
                  <td className={css.old}>{old == null ? <small>Sans prix</small> : money(old)}</td>
                  {offers.map((o, j) => {
                    const r = batch.recipients[j],
                      name = l.title + " - " + r.supplier;
                    const label =
                      o.issue ||
                      [
                        o.sku,
                        o.pack !== 1 ? "Lot de " + number(o.pack) : "",
                        deal && !r.articles[i].reusable ? "Chantier seul" : "",
                      ]
                        .filter(Boolean)
                        .join(" - ");
                    return (
                      <td key={r.supplier}>
                        {r.articles[i].excluded ? (
                          "Non demandé"
                        ) : (
                          <div className={css.offer} data-picked={col === j}>
                            {o.net ? (
                              <>
                                <Button
                                  variant="ghost"
                                  type="button"
                                  disabled={!editable || !!o.issue}
                                  aria-label={"Retenir " + name}
                                  aria-pressed={col === j}
                                  onClick={() => choose(i, j)}
                                >
                                  {o.issue ? <LockKeyhole /> : col === j ? <CircleCheck /> : <Circle />}
                                  <span>
                                    <strong>
                                      {money(o.net)}
                                      <em>/{l.unit}</em>
                                    </strong>
                                    <small className={o.issue ? css.warn : ""}>{label}</small>
                                  </span>
                                </Button>
                                <Button
                                  variant="ghost"
                                  type="button"
                                  aria-label={"Conditions - " + name}
                                  onClick={() => open({ row: i, col: j })}
                                >
                                  <Pencil />
                                </Button>
                              </>
                            ) : (
                              <Button
                                variant="ghost"
                                type="button"
                                className={css.empty}
                                disabled={!editable}
                                onClick={() => open({ row: i, col: j })}
                                aria-label={"Saisir le net - " + name}
                              >
                                <Plus />
                                Saisir
                              </Button>
                            )}
                          </div>
                        )}
                      </td>
                    );
                  })}
                  <td className={css.diff}>
                    {net == null ? (
                      <small>À choisir</small>
                    ) : old == null ? (
                      "Nouveau"
                    ) : (
                      <>
                        {diff(net - old)}
                        {!!old && (
                          <small>
                            {((net - old) / old).toLocaleString("fr-FR", {
                              style: "percent",
                              maximumFractionDigits: 1,
                            })}
                          </small>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
        {(!results.length || (filter === 1 && chosen === results.length) || (filter === 2 && !chosen)) && (
          <p className="p-4">Aucun article pour ce filtre.</p>
        )}
      </div>
      <div className={css.footer}>
        <div className={css.totals}>
          <div>
            <small>Articles retenus</small>
            <b>
              {retained.length} / {rows.length}
            </b>
          </div>
          <div>
            <small>Montant retenu HT</small>
            <b>{money(totals.total)}</b>
          </div>
          <div>
            <small>
              Écart sur {totals.comparable} article{totals.comparable > 1 ? "s" : ""}
            </small>
            {totals.comparable ? diff(totals.delta) : "-"}
          </div>
        </div>
        <div className={css.actions}>
          {!deal && (
            <Button
              type="button"
              variant="outline"
              disabled={!editable || !archive.length}
              onClick={() => setReview("archive")}
            >
              Archiver les tarifs ({archive.length})
            </Button>
          )}
          <Button
            type="button"
            disabled={!editable || !retained.length || (!deal && !book.admin)}
            onClick={() => setReview("prices")}
          >
            {deal ? "Vérifier le devis" : "Voir l'impact"}
          </Button>
        </div>
      </div>
      {!deal && !book.admin && <p className="px-4 pb-4">Seul un responsable peut valider les références.</p>}
      {edit && <OfferDialog {...props} {...edit} close={() => open(undefined)} />}
    </section>
  );
}

function OfferDialog({
  batch,
  book,
  deal,
  row,
  col,
  close,
  update,
  today,
  editable,
}: TableProps & Edit & { book: Book; close: () => void }) {
  const r = batch.recipients[col],
    a = r.articles[row],
    l = batch.lines[row];
  const { product, sku } = evaluateOffer(batch, row, col, book, today, deal?.needs);
  const [net, setNet] = useState(a.price),
    [pack, setPack] = useState(a.pack ? number(a.pack) : ""),
    [error, report] = useState("");
  const [date, setDate] = useState(r.date || today),
    [until, setUntil] = useState(r.validUntil ?? "");
  const [label, setLabel] = useState(a.articleName ?? ""),
    [ref, setRef] = useState(sku);
  const [gross, setGross] = useState(a.publicPrice ?? ""),
    [discount, setDiscount] = useState(a.discount ?? "");
  const [reusable, setReusable] = useState(a.reusable ?? !deal);
  const [transport, setTransport] = useState(r.transport ?? "");
  const [doc, setDoc] = useState(r.reference);
  function save() {
    const size = pack.trim() ? quantityOf(pack) : undefined;
    if ((net.trim() && !offerCents(net)) || size === null || !date || date > today || (until && until < date))
      return report("Vérifiez le prix net, le conditionnement et les dates.");
    const changed = a.price !== net || ref !== sku || label !== (a.articleName ?? "");
    const fresh = {
      ...a,
      price: net,
      quoteRef: ref,
      articleName: label,
      pack: size,
      publicPrice: gross,
      discount,
      reusable,
      retained: false,
      ...(changed ? { proof: undefined, sourceId: undefined } : {}),
    };
    const mode = transport === "included" || transport === "excluded" ? transport : undefined;
    // The default date alone is not a reply: it would lock a request that is still a draft.
    const replied = !!net.trim() || !!until || !!doc.trim() || date !== (r.date || today);
    const next = withRecipientFields(
      r,
      {
        date: replied ? date : r.date,
        validUntil: until,
        reference: doc,
        transport: mode,
        supplierId: r.supplierId ?? sellerFor(book, r.supplier)?.id,
      },
      !!deal,
    );
    update({
      ...batch,
      recipients: batch.recipients.map((s, k) =>
        k === col ? { ...next, articles: next.articles.map((v, n) => (n === row ? fresh : v)) } : s,
      ),
    });
    close();
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Prix et conditions - {r.supplier}</DialogTitle>
          <DialogDescription>
            {l.title} - {product?.reference} - {number(l.quantity)} {l.unit}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <fieldset disabled={!editable} className={css.rows}>
            <label>
              Prix net personnalisé HT (€ / {l.unit})
              <Input inputMode="decimal" value={net} onChange={(e) => setNet(e.target.value)} />
            </label>
            <div className={css.fields}>
              <label>
                Référence fournisseur
                <Input maxLength={120} value={ref} onChange={(e) => setRef(e.target.value)} />
              </label>
              <label>
                Libellé fournisseur
                <Input maxLength={240} value={label} onChange={(e) => setLabel(e.target.value)} />
              </label>
              <label>
                Portée du prix
                <NativeSelect
                  value={reusable ? "base" : "site"}
                  onChange={(e) => setReusable(e.target.value === "base")}
                >
                  <option value="base">Tarif entreprise</option>
                  <option value="site">Chantier seul</option>
                </NativeSelect>
              </label>
              <label>
                Conditionnement ({l.unit} par lot)
                <Input
                  placeholder="Vrac ou à l'unité"
                  value={pack}
                  inputMode="decimal"
                  onChange={(e) => setPack(e.target.value)}
                />
              </label>
            </div>
            <p className={css.hint}>Document, dates et transport communs à la réponse de {r.supplier}.</p>
            <div className={css.fields}>
              <label>
                Date de l&apos;offre
                <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
              </label>
              <label>
                Valable jusqu&apos;au
                <Input type="date" value={until} min={date} onChange={(e) => setUntil(e.target.value)} />
              </label>
            </div>
            {!until && date && reusable && (
              <small>
                Fin de validité par défaut au catalogue le {maxPriceValidTo(date).split("-").reverse().join("/")}.
              </small>
            )}
            <div className={css.fields}>
              <label>
                Référence du document
                <Input value={doc} maxLength={120} onChange={(e) => setDoc(e.target.value)} />
              </label>
              <label>
                Transport
                {product?.transport
                  ? " (réf. " + (product.transport === "included" ? "inclus" : "hors transport") + ")"
                  : ""}
                <NativeSelect value={transport} onChange={(e) => setTransport(e.target.value)}>
                  <option value="">Non précisé</option>
                  <option value="included">Inclus</option>
                  <option value="excluded">Hors transport</option>
                </NativeSelect>
              </label>
            </div>
            <Disclosure label="Prix public et remise facultatifs">
              <div className={css.fields}>
                <label>
                  Prix public HT
                  <Input value={gross} maxLength={30} onChange={(e) => setGross(e.target.value)} />
                </label>
                <label>
                  Remise (%)
                  <Input value={discount} maxLength={30} onChange={(e) => setDiscount(e.target.value)} />
                </label>
              </div>
            </Disclosure>
            {error && <p role="alert">{error}</p>}
            <Button type="button" onClick={save}>
              Enregistrer l&apos;offre
            </Button>
          </fieldset>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
