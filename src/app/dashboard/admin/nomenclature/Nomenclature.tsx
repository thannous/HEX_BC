"use client";

import { notifyCodeChange, observeCodeChanges } from "@/components/code-changes";
import { useEffect, useState, useTransition } from "react";
import {
  Check, ClipboardList, Copy, FileMinus2, FileText, ReceiptText, ShoppingCart, Truck,
} from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { FilterRow, FilterSearch } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { ChoiceChips } from "@/components/ui/chips";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoPopover } from "@/components/ui/info-popover";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { financeKinds, financeSeries, type FinanceSeries } from "@/lib/finance/numbering";
import { readNamingSettings, saveNaming } from "./actions";
import {
  annualCapacity, codePattern, codeSuggestions, defaultRules, defaults, documentLabels, groups, numberPreview, preview,
  type DocumentKind, type Entity, type Naming, type Settings,
} from "./model";
import styles from "./nomenclature.module.css";

const numbers = new Intl.NumberFormat("fr-FR");
const kinds = ["quote", "order"] as const;
const icons = { quote: FileText, order: ShoppingCart };
const financeIcons = { FAC: ReceiptText, SIT: ClipboardList, AVO: FileMinus2 };
const upcoming = [
  { title: "Bon de livraison", icon: Truck },
];
const tabs = { documents: "Documents", codes: "Codes", numbering: "Numérotation" };
type Tab = keyof typeof tabs;

/** The life of a document on one line; the step that gives the number stands out. */
function Steps({ kind }: { kind: DocumentKind }) {
  const order = kind === "order";
  const steps = order
    ? ["Brouillon", "Validation interne", "Envoyer", "Confirmation de commande", "Réceptionnée"]
    : ["Préparation", "Création de l’affaire", "Envoyer", "Réponse client"];
  return <section className={styles.block}>
    <h3>Attribution du numéro</h3>
    <ol className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-sm text-muted-foreground">
      {steps.map((step, index) => <li key={step} className={cn("not-last:after:ps-2 not-last:after:font-normal not-last:after:text-subtle-foreground not-last:after:content-['›']",
        index === 1 && "font-semibold text-foreground")}>{step}</li>)}
    </ol>
    <p className="mt-2 text-xs text-muted-foreground">
      {order ? "La validation interne fige le numéro et autorise l’envoi au fournisseur."
        : kind === "amendment" ? "Une affaire distincte par avenant lui donne son propre numéro."
          : "Les versions successives d’un devis conservent le même numéro."}
    </p>
  </section>;
}

type Props = { tenantId: string; company: string; naming: Naming; entities: Entity[] };

export function Nomenclature({ tenantId, company, naming, entities }: Props) {
  const [saved, setSaved] = useState<Settings>(() => ({
    tenantId, issuer: naming.issuer ?? "", revision: naming.revision,
    amendments: naming.amendments,
    options: naming.options ?? defaults, codes: naming.codes,
  }));
  const [draft, setDraft] = useState(saved);
  const [tab, setTab] = useState<Tab>("documents");
  const [kind, setKind] = useState<DocumentKind>("order");
  const [series, setSeries] = useState<FinanceSeries | null>(null);
  const example = series && numberPreview(series, draft, naming.month, naming.counters);
  const [projectId, setProjectId] = useState("");
  const [group, setGroup] = useState<Entity["kind"]>("project");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(40);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const stop = observeCodeChanges(tenantId, () => {
      if (pending) return;
      if (draft !== saved) {
        setError("Une fiche a changé. Rechargez la page avant de reprendre vos modifications.");
        return;
      }
      void readNamingSettings(tenantId).then(register => {
        if (!active || !register || register.revision <= saved.revision) return;
        setSaved(register);
        setDraft(register);
        setMessage("Codes actualisés.");
      }).catch(() => { if (active) setError("Rechargez la page pour actualiser les codes."); });
    });
    return () => { active = false; stop?.(); };
  }, [tenantId, pending, draft, saved]);
  const [month, setMonth] = useState(naming.month);
  const nextJanuary = String(Number(naming.month.slice(0, 2)) + 1).padStart(2, "0").slice(-2) + "01";
  const { parts, filename, remaining } = preview(kind, draft, naming.month, naming.counters);
  const family = kind === "amendment" ? "quote" : kind;
  const fields = draft.options[kind];
  const rules = draft.options.codeRules ?? { ...defaultRules, automatic: !saved.revision };
  const { counts, suggestions } = tab === "codes" ? codeSuggestions(entities, group, draft.codes, rules, saved.codes)
    : { counts: new Map<string, number>(), suggestions: new Map<string, string>() };
  function editRules(change: Partial<typeof defaultRules>) {
    const updated = { ...rules, ...change };
    updated.target = Math.min(updated.target, updated.maximum);
    edit({ options: { ...draft.options, codeRules: updated } });
  }
  const matches = entities.filter(entity => entity.kind === group &&
    [entity.name, draft.codes[group + ":" + entity.id], entity.reference].some(
      value => value?.toLocaleLowerCase("fr").includes(search.trim().toLocaleLowerCase("fr")),
    ));
  function edit(changes: Partial<Settings>) {
    setDraft({ ...draft, ...changes });
    setMessage("");
    setError("");
  }
  function save() {
    if (!/^[A-Z0-9]{1,5}$/.test(draft.issuer)) {
      setTab("codes");
      setError("Saisissez un code entreprise de 1 à 5 lettres ou chiffres.");
      return;
    }
    const seen = new Set<string>();
    const changes: Record<string, string> = {};
    for (const [key, code] of Object.entries(draft.codes)) {
      const type = key.split(":")[0] as Entity["kind"];
      if (!code) {
        if (saved.codes[key]) changes[key] = "";
        continue;
      }
      const unique = type + ":" + code;
      const tooLong = code !== saved.codes[key] && code.length > rules.maximum;
      if (!codePattern.test(code) || tooLong || code === "FG" || seen.has(unique)) {
        const name = entities.find(e => type + ":" + e.id === key)?.name ?? groups[type];
        setError(tooLong ? "Le code de " + name + " dépasse la limite de " + rules.maximum + " caractères."
          : seen.has(unique) ? "Le code " + code + " est en double dans " + groups[type] + "."
          : "Choisissez un code valide pour " + name + ". FG est réservé aux frais généraux.");
        setGroup(type);
        setTab("codes");
        setSearch("");
        setLimit(entities.length);
        return;
      }
      seen.add(unique);
      if (code !== saved.codes[key]) changes[key] = code;
    }
    startTransition(async () => {
      try {
        const amendments = Object.fromEntries(Object.entries(draft.amendments)
          .filter(([id, value]) => value !== (saved.amendments[id] ?? 0)));
        const options = { ...draft.options, codeRules: rules };
        const result = await saveNaming({ ...draft, options, codes: changes, amendments });
        if (result.revision == null) { setError(result.error); return; }
        const updated = { ...draft, options, revision: result.revision };
        setSaved(updated);
        setDraft(updated);
        setError("");
        setMessage("Nomenclature enregistrée.");
        notifyCodeChange(tenantId);
      } catch {
        setError("Enregistrement interrompu. Rechargez la page pour vérifier vos réglages.");
      }
    });
  }

  const nextNumbers = [
    ...kinds.map(key => ({ key, title: key === "quote" ? "Devis ou avenant" : "Bon de commande",
      note: key === "order" ? "Un brouillon ne prend pas de numéro." : null,
      ...preview(key, draft, month, month === naming.month ? naming.counters : {}) })),
    ...financeKinds.map(key => ({ key, title: financeSeries[key].title, note: "Suivi interne",
      ...numberPreview(key, draft, month, month === naming.month ? naming.counters : {}) })),
  ];

  return <form className={styles.root} onSubmit={event => { event.preventDefault(); save(); }}>
    <PageHeader title="Nomenclature" breadcrumbs={[{ label: "Administration", href: "/dashboard/admin" }, { label: "Nomenclature" }]}
      actions={<>
        {draft !== saved && <Button variant="outline" type="button" disabled={pending}
          onClick={() => { setDraft(saved); setMessage(""); setError(""); }}>Annuler</Button>}
        <Button type="submit" loading={pending} disabled={pending || (draft === saved && !!saved.revision)}
          leftIcon={<Check aria-hidden="true" />}>Enregistrer</Button>
      </>} />
    {error ? <Alert variant="danger" className="mb-4">{error}</Alert>
      : message ? <Alert variant="success" className="mb-4">{message}</Alert>
        : !saved.revision ? <Alert variant="info" className="mb-4">
          Le premier enregistrement active la série DEV des nouvelles affaires, les séries SIT, FAC et AVO, et la validation interne des bons avant envoi.
        </Alert> : null}
    <fieldset disabled={pending} className="min-w-0">
      <legend className="sr-only">Réglages de nomenclature de {company}</legend>
      <Tabs value={tab} onValueChange={value => setTab(value as Tab)} className="gap-6">
        <div className="border-b border-border">
          <TabsList variant="line" aria-label="Nomenclature">
            {(Object.keys(tabs) as Tab[]).map(key => <TabsTrigger key={key} value={key}>{tabs[key]}</TabsTrigger>)}
          </TabsList>
        </div>
        <TabsContent value="documents" className={styles.split}>
          <aside className="grid min-w-0 gap-4">
            <div className={styles.types} role="group" aria-label="Type de document">
              <p className="typo-meta">Type de document</p>
              {kinds.map(key => {
                const TypeIcon = icons[key];
                return <Button variant="ghost" key={key} type="button" aria-pressed={!series && key === family} onClick={() => { setSeries(null); setKind(key); }}>
                  <TypeIcon size={18} aria-hidden="true" />{documentLabels[key]}<code>{key === "order" ? "COM" : "DEV"}</code>
                </Button>;
              })}
              {financeKinds.map(key => {
                const Symbol = financeIcons[key];
                return <Button key={key} type="button" variant="ghost" aria-pressed={series === key} onClick={() => setSeries(key)}>
                  <Symbol aria-hidden="true" size={18}/>{financeSeries[key].title}<code>{key}</code>
                </Button>;
              })}
              <p className="typo-meta">À venir</p>
              {upcoming.map(({ title, icon: TypeIcon }) => (
                <Button key={title} variant="ghost" type="button" disabled>
                  <TypeIcon size={18} aria-hidden="true" />{title}
                </Button>
              ))}
            </div>
            <div className={styles.panel}>
              <p className="typo-meta">Code entreprise</p>
              <p className="flex items-center justify-between gap-4">
                <span className="typo-data">{draft.issuer || <NotFilled />}</span>
                <Button type="button" variant="link" className="pointer-coarse:min-h-11" onClick={() => setTab("codes")}>Modifier le code</Button>
              </p>
            </div>
          </aside>
          {series && example ? <section className={styles.card}>
            <div className={styles.block}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2>{financeSeries[series].title}</h2>
                <Button type="button" variant="link" onClick={() => setTab("numbering")}>Compteur annuel</Button>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{financeSeries[series].rule}</p>
              <div className={styles.preview}>
                <p className="typo-meta">Aperçu du numéro de suivi interne</p>
                <code className="my-2 block text-lg">{example.remaining ? example.parts.join("-") : "Série épuisée"}</code>
                <p className="text-xs text-muted-foreground">Cet aperçu ne réserve aucun numéro.</p>
              </div>
            </div>
            <div className={styles.block}>
              <h3>Dans Finance</h3>
              <p className="mt-2 text-sm">Les anciennes pièces gardent leur référence.</p>
              <p className="mt-1 text-sm text-muted-foreground">Ce suivi ne produit aucun document comptable et ne déclenche aucun envoi.</p>
            </div>
          </section> : <div className={styles.card}>
            <div className={styles.block}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2>{documentLabels[family]}</h2>
                <Button type="button" variant="link" onClick={() => setTab("numbering")}>Compteur annuel</Button>
              </div>
              {family === "quote" && <ChoiceChips label="Réglages du devis" size="compact" className="mt-4" value={kind}
                options={[{ value: "quote", label: "Devis initial" }, { value: "amendment", label: "Avenant" }]}
                onValueChange={value => setKind(value as DocumentKind)} />}
              <div className={styles.preview}>
                <p className="typo-meta">Exemple de référence officielle</p>
                <div className={styles.parts}>
                  {parts.map((part, index) => <div key={index}><b>{part}</b>
                    <span>{["Émetteur", "Nature", "Année et mois", "Compteur"][index]}</span></div>)}
                </div>
                {remaining > 0 ? <div className={styles.file}>
                  <div className="min-w-0 flex-1">
                    <code>{filename}</code>
                    <p className="mt-1 text-muted-foreground">{filename.length} caractères, 80 conseillés au plus</p>
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label="Copier le nom du fichier" onClick={async () => {
                    try { await navigator.clipboard.writeText(filename); setMessage("Nom du fichier copié."); }
                    catch { setError("Copie indisponible. Sélectionnez le nom du fichier pour le copier."); }
                  }}><Copy aria-hidden="true" /></Button>
                </div> : <p className="text-sm font-medium text-danger">Série {parts[1]} épuisée pour cette année</p>}
              </div>
            </div>
            <fieldset className={styles.block}>
              <legend className="float-left w-full font-semibold">Champs du nom de fichier</legend>
              <div className={styles.choices}>
                <label><input type="checkbox" checked disabled />Affaire</label>
                {(["recipient", "subject", "version"] as const).map(key => kind === "order" && key === "version" ? null :
                  <label key={key}><input type="checkbox" name={key} checked={fields[key]} onChange={event =>
                    edit({ options: { ...draft.options, [kind]: { ...fields, [key]: event.target.checked } } })} />
                    {key === "recipient" ? (kind === "order" ? "Fournisseur" : "Client") : key === "subject" ? "Objet" : "Version"}
                  </label>)}
                {kind === "amendment" && <label><input type="checkbox" checked disabled />N° d’avenant</label>}
              </div>
            </fieldset>
            {kind === "amendment" && <section className={styles.block}>
              <h3>Identifier un avenant</h3>
              <p className="mt-1 mb-4 text-sm text-muted-foreground">
                À choisir avant le premier PDF. Effacez le rang pour revenir à un devis.
              </p>
              <label htmlFor="amendment-project">Affaire de la série DEV</label>
              <NativeSelect id="amendment-project" value={projectId} onChange={event => setProjectId(event.target.value)}
                wrapperClassName="my-2">
                <option value="">Choisir une affaire</option>
                {entities.filter(e => e.kind === "project" && e.estimate_reference?.includes("-DEV-")).map(e =>
                  <option key={e.id} value={e.id}>
                    {e.estimate_reference} · {e.name}{draft.amendments[e.id] ? " · AVT_" + draft.amendments[e.id] : ""}
                  </option>)}
              </NativeSelect>
              {projectId && <>
                <label htmlFor="amendment-position">N° d’avenant</label>
                <Input type="number" id="amendment-position" min={1} max={9999} step={1} value={draft.amendments[projectId] || ""}
                  onChange={event => edit({ amendments: { ...draft.amendments, [projectId]: Number(event.target.value) } })} />
              </>}
            </section>}
            <Steps kind={kind} />
          </div>}
        </TabsContent>
        <TabsContent value="codes" className="grid min-w-0 gap-4">
          <div className={styles.panel}>
            <label htmlFor="issuer" className="block">Code entreprise</label>
            <Input className="my-2 max-w-48 font-mono" id="issuer" name="issuer" maxLength={5} value={draft.issuer}
              aria-describedby="issuer-hint" autoComplete="off" spellCheck={false} autoCorrect="off"
              onChange={event => edit({ issuer: event.target.value.toUpperCase() })} />
            <p id="issuer-hint" className="text-xs text-muted-foreground">{company} · 1 à 5 lettres ou chiffres</p>
            <p className="mt-1 text-xs text-muted-foreground">Début des nouvelles références. Les numéros déjà attribués ne changent pas.</p>
          </div>
          <RegisterCard flush title="Codes abrégés">
            <div role="group" aria-labelledby="code-rules" className="border-t border-border-subtle px-6 py-4 text-sm">
              <div className="flex items-center gap-1">
                <h3 id="code-rules">Règles communes aux trois catégories</h3>
                <InfoPopover size="sm" label="Règles des codes" title="Règles des codes">
                  Pour une affaire, la référence passe avant le nom. Chaque code est unique dans sa catégorie ; en cas de
                  doublon, la suggestion ajoute un numéro. Sans code, le fichier prend les 10 premiers caractères de la
                  référence ou du nom.
                </InfoPopover>
              </div>
              <div className="mt-2 flex flex-wrap items-start gap-x-8 gap-y-4">
                <label>Longueur visée
                  <NativeSelect size="sm" value={rules.target} onChange={event => editRules({ target: Number(event.target.value) })}>
                    {Array.from({ length: rules.maximum - 2 }, (_, index) => <option key={index} value={index+3}>{index+3} caractères</option>)}
                  </NativeSelect>
                </label>
                <label>Longueur maximale
                  <NativeSelect size="sm" value={rules.maximum} onChange={event => editRules({ maximum: Number(event.target.value) })}>
                    {Array.from({ length: 8 }, (_, index) => <option key={index} value={index+3}>{index+3} caractères</option>)}
                  </NativeSelect>
                </label>
                <div className={styles.rules}>
                  <label>
                    <input type="checkbox" checked={rules.preferFull !== false} onChange={event => editRules({ preferFull: event.target.checked })} />
                    Garder le nom ou la référence en entier si la longueur le permet
                  </label>
                  <label>
                    <input type="checkbox" checked={rules.ignoreLegal !== false} onChange={event => editRules({ ignoreLegal: event.target.checked })} />
                    Ignorer les formes juridiques (SAS, SARL, SCI…)
                  </label>
                  <label>
                    <input type="checkbox" checked={rules.automatic} onChange={event => editRules({ automatic: event.target.checked })} />
                    Attribuer automatiquement un code à la création
                  </label>
                </div>
              </div>
              <p className="mt-4 text-xs text-muted-foreground">Majuscules, chiffres et tirets. FG est réservé aux frais généraux.</p>
            </div>
            <div className="border-t border-border-subtle" />
            <FilterRow label="Filtres des codes">
              <FilterSearch placeholder="Rechercher une fiche (nom, référence, code)" value={search}
                onChange={value => { setSearch(value); setLimit(40); }} />
              <ChoiceChips variant="filter" label="Catégorie" value={group}
                options={(Object.keys(groups) as Entity["kind"][]).map(key => ({ value: key, label: groups[key] }))}
                onValueChange={value => { setGroup(value as Entity["kind"]); setLimit(40); setSearch(""); }} />
            </FilterRow>
            {matches.length ? <RegisterTableScroll label="Codes abrégés">
              <table className="register-table [--register-table-edge:var(--space-6)]" data-register="atelier">
                <thead><tr>
                  <th scope="col">Nom</th><th scope="col">Code court</th><th scope="col">Suggestion</th>
                  <th scope="col"><span className="sr-only">Action</span></th>
                </tr></thead>
                <tbody>
                  {matches.slice(0, limit).map(entity => {
                    const key = group + ":" + entity.id;
                    const suggestion = suggestions.get(key) ?? "";
                    const value = draft.codes[key] ?? "";
                    const duplicate = (counts.get(value) ?? 0) > 1;
                    const changeCode = (code: string) => edit({ codes: { ...draft.codes, [key]: code.toUpperCase() } });
                    return <tr key={key}>
                      <th scope="row" className="w-full max-w-0 min-w-48 pr-4">
                        <label htmlFor={key} className="block truncate" title={[entity.name, entity.reference].filter(Boolean).join(" · ")}>{entity.name}
                          {entity.reference && <span className="ps-2 text-muted-foreground">{entity.reference}</span>}
                        </label>
                      </th>
                      <td className="min-w-36">
                        <CellInput id={key} name={key} maxLength={rules.maximum} value={value} aria-invalid={duplicate || undefined} autoComplete="off"
                          aria-describedby={duplicate ? key + "-duplicate" : undefined}
                          spellCheck={false} autoCorrect="off" className="font-mono" onChange={e => changeCode(e.target.value)} />
                        {duplicate && <span id={key + "-duplicate"} className="block pb-1 text-xs text-danger">Code déjà utilisé</span>}
                      </td>
                      <td className="min-w-28 font-mono">{suggestion || <span className="font-sans text-muted-foreground">À saisir</span>}</td>
                      <td className="min-w-28 text-end">{suggestion && value !== suggestion ? <Button type="button" variant="outline" size="xs"
                        aria-label={"Appliquer la suggestion pour " + entity.name} onClick={() => changeCode(suggestion)}>Appliquer</Button> : null}</td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </RegisterTableScroll> : <EmptyState variant="plain" title="Aucune fiche trouvée" />}
            {limit < matches.length && <div className="border-t border-border-subtle px-6 py-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setLimit(limit + 40)}>Afficher la suite</Button>
            </div>}
          </RegisterCard>
        </TabsContent>
        <TabsContent value="numbering">
          <RegisterCard flush title="Numérotation annuelle" actions={
            <ChoiceChips label="Mois de l’aperçu" size="compact" value={month} onValueChange={setMonth}
              options={[{ value: naming.month, label: "Ce mois" }, { value: nextJanuary, label: "Simuler janvier prochain" }]} />}>
            <p className="px-6 pb-4 text-sm text-muted-foreground">
              {numbers.format(annualCapacity)} numéros par série et par an ; le compteur repart à 1 le 1er janvier.
            </p>
            <RegisterTableScroll label="Prochains numéros">
              <table className="register-table">
                <thead><tr><th scope="col">Série</th><th scope="col">Prochain numéro</th><th scope="col" data-figure>Restants</th></tr></thead>
                <tbody>
                  {nextNumbers.map(({ key, title, note, parts: next, remaining: left }) => <tr key={key}>
                    <th scope="row">{title}{note && <span className="ps-2 text-xs text-muted-foreground">{note}</span>}</th>
                    <td className="font-mono">{left ? next.join("-") : <Badge variant="danger" size="sm">Série épuisée</Badge>}</td>
                    <td data-figure>{numbers.format(left)}</td>
                  </tr>)}
                </tbody>
              </table>
            </RegisterTableScroll>
            <Disclosure label="Quelle longueur prévoir ?" className="border-t border-border-subtle px-6">
              <p className="text-sm">Référence : 20 caractères. Nom de fichier : 80 au plus, .pdf compris. Objet : 20 conseillés, 35 au plus.</p>
            </Disclosure>
          </RegisterCard>
        </TabsContent>
      </Tabs>
    </fieldset>
  </form>;
}
