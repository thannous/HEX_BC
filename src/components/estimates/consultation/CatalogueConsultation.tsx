"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { useUserContext } from "@/lib/auth/user-context";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { formatEUR } from "@/lib/money";
import { formatDecimalInput as number } from "@/lib/numeric-input/parsers";
import { localDay } from "@/lib/estimates/kit-price-sources";
import { expandSupplies, loadBook, searchSupplies } from "@/lib/estimates/consultation/catalogue-actions";
import { type Batch, createBatch, quantityOf, workspaceSchema } from "@/lib/estimates/consultation/drafts";
import { type Article, articleBasis, sellerFor } from "@/lib/estimates/consultation/net-prices";
import { SupplierDrafts } from "./SupplierDrafts";
import css from "./NetTable.module.css";

type Setup = { scope: string; ids: string[]; kits: boolean };
type Draft = { batch: Batch; prices: boolean };
type Pick = { name: string; amount: string };
const stable = { revalidateOnFocus: false, shouldRetryOnError: false };

function readDrafts(key: string) {
  const raw = localStorage.getItem(key);
  if (!raw) return [];
  const { batches } = workspaceSchema.parse(JSON.parse(raw));
  return batches.filter((b) => b.currency === "EUR" && b.lines.length);
}

export function CatalogueConsultation(props: Setup) {
  const { tenantId, profile } = useUserContext();
  if (props.scope !== tenantId + "/" + profile?.id) return null;
  return <MyConsultations {...props} />;
}

function MyConsultations(props: Setup) {
  const { scope } = props;
  const [draft, setDraft] = useState<Draft>(),
    [restore, setRestore] = useState<Draft>(),
    [notice, setNotice] = useState("");
  const key = "mergeone/consultations/catalogue/" + scope;
  const { data: history, mutate } = useSWR(["local-consultations", key], () => readDrafts(key));
  function save(batch: Batch) {
    try {
      const data = {
        whole: [],
        manual: [],
        choices: {},
        batches: [batch, ...readDrafts(key).filter((b) => b.created !== batch.created)],
      };
      localStorage.setItem(key, JSON.stringify(workspaceSchema.parse(data)));
      void mutate(data.batches, false);
      setNotice("Brouillon enregistré dans ce navigateur.");
    } catch {
      setNotice("Enregistrement local impossible. Gardez cet onglet ouvert.");
    }
  }
  async function ready() {
    try {
      await loadBook(scope, []);
      return true;
    } catch {
      setNotice("Vérifiez votre compte et rechargez la page.");
      return false;
    }
  }
  function show(next?: Draft) {
    setNotice("");
    setDraft(next);
  }
  return (
    <div className="min-w-0 space-y-4">
      <div className={css.toolbar}>
        {draft ? (
          <div className={css.tabs}>
            <Button
              variant="ghost"
              type="button"
              aria-pressed={!draft.prices}
              onClick={() => show({ ...draft, prices: false })}
            >
              Demandes
            </Button>
            <Button
              variant="ghost"
              type="button"
              aria-pressed={draft.prices}
              onClick={() => show({ ...draft, prices: true })}
            >
              Tableau des prix nets
            </Button>
          </div>
        ) : (
          <h2 className={css.title}>Préparer une demande</h2>
        )}
        {draft ? (
          <div className={css.actions}>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setRestore(draft);
                show();
              }}
            >
              Retour à la sélection
            </Button>
            <Button type="button" variant="outline" onClick={() => save(draft.batch)}>
              Enregistrer sur cet appareil
            </Button>
          </div>
        ) : (
          !!history?.length && (
            <NativeSelect
              wrapperClassName="max-w-80"
              aria-label="Brouillons sur cet appareil"
              value=""
              onChange={(e) => {
                const batch = history.find((b) => b.created === e.target.value);
                if (batch) show({ batch, prices: true });
              }}
            >
              <option value="">Brouillons sur cet appareil ({history.length})</option>
              {history.map((b) => (
                <option key={b.created} value={b.created}>
                  {new Date(b.created).toLocaleString("fr-FR")} - {b.lines[0].title} ({b.lines.length})
                </option>
              ))}
            </NativeSelect>
          )
        )}
      </div>
      {!draft && restore && (
        <div className={css.actions}>
          <Button type="button" variant="outline" onClick={() => show(restore)}>
            Reprendre la consultation en cours
          </Button>
          <span className={css.hint}>Enregistrez-la sur cet appareil pour la conserver après fermeture.</span>
        </div>
      )}
      {notice && (
        <p role="status" className={css.note}>
          {notice}
        </p>
      )}
      <div hidden={!!draft}>
        <Preparation {...props} open={show} />
      </div>
      {draft && (
        <SupplierDrafts
          key={draft.batch.created}
          scope={scope}
          catalogue
          editable
          ready={ready}
          today={localDay()}
          batch={draft.batch}
          offers={draft.prices}
          currency="EUR"
          canApply={() => false}
          onOffer={() => undefined}
          update={(batch) => show({ ...draft, batch })}
        />
      )}
    </div>
  );
}

function Preparation({ scope, kits, ids, open }: Setup & { open: (draft: Draft) => void }) {
  const [assemblies, switchTo] = useState(kits);
  const [query, search] = useState(""),
    [term, setTerm] = useState(""),
    [page, move] = useState(0);
  const [filter, restrict] = useState("all");
  const [picked, pick] = useState<Record<string, Pick>>(() =>
    Object.fromEntries(ids.map((id) => [id, { name: "", amount: "1" }])),
  );
  const [custom, adjust] = useState<Record<string, string>>({});
  const [skipped, skip] = useState<string[]>([]),
    [names, select] = useState<string[]>([]);
  const [deadline, setDeadline] = useState(() => localDay(new Date(Date.now() + 7 * 86400000)));
  const today = localDay();
  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(query.trim());
      move(0);
    }, 280);
    return () => clearTimeout(timer);
  }, [query]);
  const list = useSWR(
    ["supply-search", scope, term, assemblies, page, filter],
    () => searchSupplies(scope, term, assemblies, filter, page * 40),
    stable,
  );
  const chosen = Object.keys(picked);
  const roots = chosen.map((id) => ({ id, quantity: quantityOf(picked[id].amount) ?? 1 }));
  const kitsBook = useSWR(
    assemblies && chosen.length ? ["kit-components", scope, roots] : null,
    () => expandSupplies(scope, roots),
    stable,
  );
  // Sorted: ticking an article of the page must not change the key and reload the list.
  const idsToLoad = assemblies ? [] : [...new Set([...chosen, ...(list.data ?? []).map((l) => l.id)])].sort();
  const book = useSWR(["prepare-consultation", scope, idsToLoad], () => loadBook(scope, idsToLoad), stable);
  const byId = new Map(book.data?.articles.map((a) => [a.id, a]));
  const source = assemblies ? (kitsBook.data?.articles ?? []) : chosen.flatMap((id) => byId.get(id) ?? []);
  const fits = (p: Article) => filter === "all" || (filter === "missing" ? p.price == null : p.price !== null && p.old);
  const offered = source.filter(fits);
  const lines = offered.filter((p) => !skipped.includes(p.id));
  const options = (list.data ?? []).filter((x) => assemblies || (!!byId.get(x.id) && fits(byId.get(x.id)!)));
  const invalid =
    !!(book.error || kitsBook.error) ||
    !book.data ||
    !lines.length ||
    !names.length ||
    deadline < today ||
    (assemblies && chosen.some((id) => !quantityOf(picked[id].amount))) ||
    lines.some((p) => !quantityOf(custom[p.id] ?? number(p.quantity))) ||
    names.some((name) => !sellerFor(book.data!, name));
  function toggle(id: string, name: string) {
    const next = { ...picked };
    if (id in next) delete next[id];
    else next[id] = { name, amount: "1" };
    pick(next);
    // Another assembly changes the composed quantities. Another article leaves the typed ones alone.
    adjust(assemblies ? {} : Object.fromEntries(Object.entries(custom).filter(([key]) => key !== id)));
    skip([]);
  }
  function start(prices: boolean) {
    if (invalid) return;
    const batch = createBatch(
      lines.map((p) => ({
        key: p.id,
        basis: articleBasis(p),
        title: p.designation,
        details: p.details,
        unit: p.unit,
        quantity: quantityOf(custom[p.id] ?? number(p.quantity))!,
        estimate: null,
        measured: null,
        sources: p.reference ? [p.reference] : [],
        lines: [],
        indices: [],
      })),
      names,
      deadline,
      "EUR",
      [],
    );
    for (const r of batch.recipients) r.supplierId = sellerFor(book.data!, r.supplier)?.id;
    open({ batch, prices });
  }
  return (
    <div className={css.selection}>
      <section className={css.sheet}>
        <div className={css.body}>
          <div className={css.actions}>
            <div className={css.tabs}>
              {["Articles", "Ouvrages"].map((label, i) => (
                <Button
                  variant="ghost"
                  type="button"
                  key={label}
                  aria-pressed={assemblies === !!i}
                  onClick={() => {
                    if (assemblies === !!i) return;
                    switchTo(!!i);
                    pick({});
                    skip([]);
                    adjust({});
                    move(0);
                    search("");
                    setTerm("");
                    restrict("all");
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            <NativeSelect
              aria-label="Filtrer les articles par achat"
              wrapperClassName="w-auto"
              value={filter}
              onChange={(e) => {
                restrict(e.target.value);
                move(0);
              }}
            >
              <option value="all">Tous les achats</option>
              <option value="missing">Prix absent</option>
              <option value="old">Ancien ou non daté</option>
            </NativeSelect>
          </div>
          <Input
            type="search"
            aria-label="Recherche dans le catalogue"
            placeholder={assemblies ? "Nom ou code de l'ouvrage" : "Code interne, désignation, matière…"}
            value={query}
            maxLength={120}
            onChange={(e) => search(e.target.value)}
          />
          {list.error || book.error ? (
            <p role="alert">Catalogue indisponible. Rechargez la page.</p>
          ) : list.isLoading || book.isLoading ? (
            <p role="status">Recherche…</p>
          ) : (
            <div className={css.list} key={page + term + filter}>
              {!options.length && <p className={css.hint}>Aucun résultat sur cette page.</p>}
              {options.map((item) => {
                const p = byId.get(item.id);
                return (
                  <label className={css.row} key={item.id}>
                    <span>
                      <input
                        type="checkbox"
                        checked={!!picked[item.id]}
                        disabled={!picked[item.id] && chosen.length >= 500}
                        onChange={() => toggle(item.id, item.name)}
                      />
                      {item.name}
                      <small className="block">
                        <span className={css.code}>{item.code || "Sans code"}</span> {p?.details}
                      </small>
                    </span>
                    {p && (
                      <span className={css.hint}>
                        {p.price == null ? "Sans prix" : formatEUR(p.price) + " / " + p.unit}
                        {p.price !== null && p.old && <small className="block text-right">À revoir</small>}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          )}
          <div className={css.actions}>
            <Button type="button" variant="outline" disabled={!page} onClick={() => move(page - 1)}>
              Précédent
            </Button>
            <span className={css.hint}>Page {page + 1}</span>
            <Button type="button" variant="outline" disabled={list.data?.length !== 40} onClick={() => move(page + 1)}>
              Suivant
            </Button>
          </div>
        </div>
      </section>
      <section className={css.sheet}>
        <div className={css.body}>
          <div className="flex items-center justify-between">
            <h3>Articles à consulter ({lines.length})</h3>
            {!!chosen.length && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  pick({});
                  skip([]);
                  adjust({});
                }}
              >
                Vider la sélection
              </Button>
            )}
          </div>
          {!chosen.length && (
            <p className={css.note}>
              Cochez les{" "}
              {assemblies
                ? "ouvrages à décomposer. Les articles communs seront regroupés."
                : "articles à comparer, puis précisez les quantités."}
            </p>
          )}
          {assemblies &&
            chosen.map((id) => (
              <label className={css.row} key={id}>
                <span>{picked[id].name || "Ouvrage sélectionné"}</span>
                {kitsBook.data?.included.includes(id) ? (
                  <span className={css.hint}>Déjà inclus</span>
                ) : (
                  <Input
                    className="w-24"
                    aria-label="Quantité d'ouvrages"
                    inputMode="decimal"
                    value={picked[id].amount}
                    onChange={(e) => {
                      pick({ ...picked, [id]: { ...picked[id], amount: e.target.value } });
                      adjust({});
                    }}
                  />
                )}
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Retirer cet ouvrage"
                  onClick={() => toggle(id, "")}
                >
                  <Trash2 />
                </Button>
              </label>
            ))}
          {kitsBook.error && <p role="alert">Vérifiez la composition des ouvrages.</p>}
          {kitsBook.isLoading && <p>Décomposition en cours…</p>}
          {!!kitsBook.data?.issues.length && (
            <Disclosure className={css.warn} label={kitsBook.data.issues.length + " composants écartés"}>
              Vérifiez les liens, les unités et les quantités. {kitsBook.data.issues.join(" - ")}
            </Disclosure>
          )}
          {!assemblies && book.data && source.length !== chosen.length && (
            <p className={css.warn}>Les articles inactifs ou non validés ont été écartés.</p>
          )}
          {source.length > offered.length && (
            <p className={css.hint}>{source.length - offered.length} article(s) hors filtre.</p>
          )}
          {!!offered.length && (
            <div className={css.list}>
              {offered.map((p) => (
                <div key={p.id} className={css.row}>
                  <span>
                    {p.designation}
                    <small className="block">
                      <span className={css.code}>{p.reference}</span> {p.details}
                    </small>
                  </span>
                  {!skipped.includes(p.id) && (
                    <>
                      <Input
                        className="w-20"
                        inputMode="decimal"
                        aria-label={"Quantité de " + p.designation}
                        value={custom[p.id] ?? number(p.quantity)}
                        onChange={(e) => adjust({ ...custom, [p.id]: e.target.value })}
                      />
                      <span>{p.unit}</span>
                    </>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={(skipped.includes(p.id) ? "Réintégrer " : "Retirer ") + p.designation}
                    onClick={() =>
                      assemblies
                        ? skip(skipped.includes(p.id) ? skipped.filter((id) => id !== p.id) : [...skipped, p.id])
                        : toggle(p.id, p.designation)
                    }
                  >
                    {skipped.includes(p.id) ? <Plus /> : <Trash2 />}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <label className="grid gap-2 font-medium">
            Fournisseurs
            <NativeSelect value="" onChange={(e) => select([...names, e.target.value])}>
              <option value="" disabled>
                Ajouter un fournisseur…
              </option>
              {book.data?.sellers.map((s) => (
                <option value={s.name} key={s.id} disabled={names.includes(s.name) || !sellerFor(book.data!, s.name)}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          </label>
          {book.data && !book.data.sellers.length && (
            <p className={css.warn}>Ajoutez un fournisseur actif dans le référentiel.</p>
          )}
          {!!names.length && (
            <div className={css.actions}>
              {names.map((n) => (
                <Button type="button" variant="outline" key={n} onClick={() => select(names.filter((v) => v !== n))}>
                  {n} ×
                </Button>
              ))}
            </div>
          )}
          <label className={css.row}>
            <span>Réponse souhaitée le</span>
            <Input
              className="w-auto"
              type="date"
              min={today}
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
            />
          </label>
          <div className={css.actions}>
            <Button type="button" variant="outline" disabled={invalid} onClick={() => start(false)}>
              Préparer les demandes
            </Button>
            <Button type="button" disabled={invalid} onClick={() => start(true)}>
              Comparer les prix <ArrowRight />
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
