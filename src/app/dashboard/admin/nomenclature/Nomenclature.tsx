"use client";

import { notifyCodeChange, observeCodeChanges } from "@/components/code-changes";
import { useEffect, useState, useTransition } from "react";
import {
  ArrowRight, CalendarDays, Check, Copy, FileCheck2, Files, FileText, Hash, Info,
  ClipboardList, FileMinus2, LockKeyhole, PackageCheck, Pencil, ReceiptText, Send, ShoppingCart, Tags, Truck,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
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
const tabs = [
  { title: "Documents", icon: Files },
  { title: "Code entreprise", icon: Tags },
  { title: "Numérotation", icon: Hash },
];

function Steps({ kind }: { kind: DocumentKind }) {
  const order = kind === "order";
  const steps = order
    ? ["Brouillon", "Validation interne", "Envoyer", "Confirmation de commande", "Réceptionnée"]
    : ["Préparation", "Création de l’affaire", "Envoyer", "Réponse client"];
  const symbols = [Pencil, LockKeyhole, Send, FileCheck2, PackageCheck];
  return <section className={styles.block}>
    <h3>Attribution du numéro</h3>
    <ol className={styles.steps}>
      {steps.map((step, index) => {
        const Icon = symbols[index];
        return <li key={step}><span><Icon aria-hidden="true" size={17} /></span>{step}</li>;
      })}
    </ol>
    <p className={styles.note}><Info size={16} aria-hidden="true" />
      {order ? "La validation interne fige le numéro et autorise l’envoi au fournisseur."
        : kind === "amendment" ? "Créez une affaire distincte pour chaque avenant afin de lui attribuer son propre numéro DEV."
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
  const [tab, setTab] = useState(0);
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
  const { parts, filename, remaining, maxLength } = preview(kind, draft, naming.month, naming.counters);
  const family = kind === "amendment" ? "quote" : kind;
  const Icon = icons[family];
  const fields = draft.options[kind];
  const rules = draft.options.codeRules ?? { ...defaultRules, automatic: !saved.revision };
  const { counts, suggestions } = tab === 1 ? codeSuggestions(entities, group, draft.codes, rules, saved.codes)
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
      setTab(1);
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
        setTab(1);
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

  const issuerField = (
    <div>
      <label htmlFor="issuer">Code entreprise</label>
      <Input className="my-2 font-mono" id="issuer" name="issuer" maxLength={5} value={draft.issuer}
        aria-describedby="issuer-hint" autoComplete="off" spellCheck={false} autoCorrect="off"
        onChange={event => edit({ issuer: event.target.value.toUpperCase() })} />
      <p id="issuer-hint" className="text-xs text-muted-foreground">{company} · 1 à 5 lettres ou chiffres</p>
    </div>
  );

  return <form className={styles.root} onSubmit={event => { event.preventDefault(); save(); }}>
    <PageHeader title="Nomenclature" breadcrumbs={[{ label: "Administration", href: "/dashboard/admin" }, { label: "Nomenclature" }]}
      description="Références et noms de fichiers des documents de l’entreprise."
      actions={<>
        {draft !== saved && <Button variant="ghost" type="button" disabled={pending}
          onClick={() => { setDraft(saved); setMessage(""); setError(""); }}>Annuler</Button>}
        <Button type="submit" size="lg" loading={pending} disabled={pending || (draft === saved && !!saved.revision)}>
          <Check aria-hidden="true" />Enregistrer
        </Button>
      </>} />
    {error && <p role="alert" className="mb-4 text-danger">{error}</p>}
    <p role="status" className="text-success">{message}</p>
    {!saved.revision && <p className="mb-4 text-sm text-muted-foreground">
      Le premier enregistrement active la série DEV pour les nouvelles affaires et la validation interne des bons avant envoi, ainsi que les numéros de suivi SIT, FAC et AVO dans Finance.
    </p>}
    <fieldset disabled={pending} className="min-w-0">
      <legend className="sr-only">Réglages de nomenclature de {company}</legend>
      <nav className={styles.tabs} aria-label="Nomenclature">
        {tabs.map(({ title, icon: Symbol }, index) => <Button variant="ghost" key={title} type="button" aria-pressed={tab === index}
          onClick={() => setTab(index)}><Symbol size={17} aria-hidden="true" />{title}</Button>)}
      </nav>
      {tab === 0 && <div className={styles.split}>
        <aside className="grid gap-4">
          <div className={styles.types} role="group" aria-label="Type de document">
            <p className={styles.caption}>Type de document</p>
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
            <p className={styles.caption}>À venir</p>
            {upcoming.map(({ title, icon: TypeIcon }) => (
              <Button key={title} variant="ghost" type="button" disabled>
                <TypeIcon size={18} aria-hidden="true" />{title}
              </Button>
            ))}
          </div>
          <div className={styles.panel}>
            {issuerField}
            <Button type="button" className="mt-2" variant="link" onClick={() => setTab(1)}>
              Gérer les codes <ArrowRight aria-hidden="true" />
            </Button>
          </div>
        </aside>
        {series && example ? <section className={styles.card}>
          <div className={styles.block}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2>{financeSeries[series].title}</h2>
              <Button type="button" variant="link" onClick={()=>setTab(2)}>Compteur annuel</Button>
            </div>
            <p className="mt-4 text-sm">{financeSeries[series].rule}</p>
          </div>
          <div className={styles.block}>
            <p className={styles.caption}>Aperçu du numéro de suivi interne</p>
            <code className="my-4 block text-lg">{example.remaining ? example.parts.join("-") : "Série épuisée"}</code>
            <p className="text-sm text-muted-foreground">Code entreprise · série · année et mois · compteur annuel. Cet aperçu ne réserve aucun numéro.</p>
          </div>
          <div className={styles.block}>
            <h3>Dans Finance</h3>
            <p className="mt-2 text-sm">La référence d’origine reste visible. Les codes de l’affaire et du client sont repris si la pièce est rattachée. Les anciennes pièces conservent leurs références.</p>
            <p className="mt-2 text-sm text-muted-foreground">Ce suivi ne produit aucun document comptable et ne déclenche aucun envoi.</p>
          </div>
        </section> : <div className={styles.card}>
          <div className={styles.block}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2><Icon size={22} aria-hidden="true" />{documentLabels[family]}</h2>
              <Button type="button" variant="link" onClick={() => setTab(2)}><CalendarDays aria-hidden="true" /> Compteur annuel</Button>
            </div>
            {family === "quote" && (
              <div role="group" aria-label="Réglages du devis" className="mt-4 flex flex-wrap gap-1">
                {(["quote", "amendment"] as const).map(key => (
                  <Button key={key} type="button" variant={kind === key ? "primary" : "ghost"}
                    aria-pressed={kind === key} onClick={() => setKind(key)}>
                    {key === "quote" ? "Devis initial" : "Avenant"}
                  </Button>
                ))}
              </div>
            )}
            <div className={styles.preview}>
              <p className={styles.caption}>Exemple de référence officielle</p>
              <div className={styles.parts}>
                {parts.map((part, index) => <div key={index}><b>{part}</b>
                  <span>{["Émetteur", "Nature", "Année et mois", "Compteur"][index]}</span></div>)}
              </div>
              <p className="mx-4 mb-4 text-center text-xs">
                {remaining ? <>Référence de {parts.join("-").length} caractères · {maxLength} maximum {draft.issuer ? "avec ce code" : ""}</>
                  : <>Série {parts[1]} épuisée pour cette année</>}
                <br />Compteur de 1 à 5 chiffres · {numbers.format(remaining)} sur {numbers.format(annualCapacity)} disponibles
              </p>
              {remaining > 0 && <div className={styles.file}>
                <FileText size={17} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <code>{filename}</code>
                  <p className="mt-1 text-xs">Exemple de {filename.length} caractères · 80 conseillés au maximum, .pdf inclus</p>
                </div>
                <Button type="button" variant="ghost" size="icon" aria-label="Copier le nom du fichier" onClick={async () => {
                  try { await navigator.clipboard.writeText(filename); setMessage("Nom du fichier copié."); }
                  catch { setError("Copie indisponible. Sélectionnez le nom du fichier pour le copier."); }
                }}><Copy aria-hidden="true" /></Button>
              </div>}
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
            <p className="my-4 text-sm text-muted-foreground">
              Choisissez le devis dédié à l’avenant avant son premier PDF. Effacez le rang pour le reclasser en devis.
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
      </div>}
      {tab === 1 && <div className="grid gap-4">
        <div className={styles.panel}>
          <div className="flex flex-wrap items-center gap-4">
            {issuerField}
            <p className="max-w-md text-sm text-muted-foreground">
              Ce code apparaît au début des nouvelles références de devis et de bons de commande.
              Les numéros déjà attribués restent inchangés.
            </p>
          </div>
        </div>
        <section className={styles.panel}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2>Codes abrégés</h2>
            <div className="flex flex-wrap gap-1">
              {(Object.keys(groups) as Entity["kind"][]).map(key => <Button key={key} type="button"
                variant={group === key ? "primary" : "ghost"} aria-pressed={group === key}
                onClick={() => { setGroup(key); setLimit(40); setSearch(""); }}>{groups[key]}</Button>)}
            </div>
          </div>
          <fieldset className="my-4 rounded-control border border-border p-4">
            <legend className="px-2 text-sm font-semibold">Règles communes aux trois catégories</legend>
            <div className="flex flex-wrap gap-4">
              <label className="text-sm">Longueur visée
                <NativeSelect value={rules.target} onChange={event => editRules({ target: Number(event.target.value) })}>
                  {Array.from({ length: rules.maximum - 2 }, (_, index) => <option key={index} value={index+3}>{index+3} caractères</option>)}
                </NativeSelect>
              </label>
              <label className="text-sm">Longueur maximale
                <NativeSelect value={rules.maximum} onChange={event => editRules({ maximum: Number(event.target.value) })}>
                  {Array.from({ length: 8 }, (_, index) => <option key={index} value={index+3}>{index+3} caractères</option>)}
                </NativeSelect>
              </label>
            </div>
            <label className="mt-4 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={rules.preferFull !== false} onChange={event => editRules({ preferFull: event.target.checked })} />
              Conserver le nom complet ou la référence si la longueur maximale le permet
            </label>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={rules.ignoreLegal !== false} onChange={event => editRules({ ignoreLegal: event.target.checked })} />
              Ignorer les formes juridiques (SAS, SARL, SCI…)
            </label>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={rules.automatic} onChange={event => editRules({ automatic: event.target.checked })} />
              Attribuer automatiquement un code à la création
            </label>
            <p className="mt-2 text-sm text-muted-foreground">Pour une affaire, la référence est prioritaire sur le nom.
              La longueur visée sert à abréger les noms trop longs.
              Les codes existants restent modifiables ici ou dans chaque fiche. Chaque code est unique dans sa catégorie.
              En cas de doublon, la suggestion inclut un numéro.</p>
          </fieldset>
          <p className="mb-4 text-sm text-muted-foreground">Lettres majuscules, chiffres et tirets. FG est réservé aux frais généraux.
            Sans code, le nom de fichier reprend les 10 premiers caractères de la référence ou du nom.</p>
          <div role="search"><Input name="search" type="search" aria-label="Rechercher une fiche" placeholder="Nom, référence ou code"
            value={search} onChange={event => { setSearch(event.target.value); setLimit(40); }} /></div>
          <div className={styles.head}><span>Nom complet</span><span>Code court</span><span>Suggestion</span></div>
          {matches.slice(0, limit).map(entity => {
            const key = group + ":" + entity.id;
            const suggestion = suggestions.get(key) ?? "";
            const value = draft.codes[key] ?? "";
            const duplicate = (counts.get(value) ?? 0) > 1;
            const changeCode = (code: string) => edit({ codes: { ...draft.codes, [key]: code.toUpperCase() } });
            return <div key={key} className={styles.entry}>
              <label htmlFor={key}>{entity.name}
                {entity.reference && <span className="block text-xs text-muted-foreground">{entity.reference}</span>}
                {duplicate && <span className="block text-xs text-danger">Code déjà utilisé</span>}
              </label>
              <Input id={key} name={key} maxLength={rules.maximum} value={value} aria-invalid={duplicate} autoComplete="off"
                spellCheck={false} autoCorrect="off" className="font-mono" onChange={e => changeCode(e.target.value)} />
              <code>{suggestion || "À saisir"}</code>
              <Button type="button" variant="outline" disabled={!suggestion || value === suggestion}
                aria-label={"Appliquer la suggestion pour " + entity.name} onClick={() => changeCode(suggestion)}>Appliquer</Button>
            </div>;
          })}
          {!matches.length && <p className="py-6 text-muted-foreground">Aucune fiche trouvée.</p>}
          {limit < matches.length && <Button type="button" variant="outline" onClick={() => setLimit(limit + 40)}>Afficher la suite</Button>}
        </section>
      </div>}
      {tab === 2 && <section className={styles.panel}>
        <h2>Numérotation annuelle</h2>
        <p className="my-4 text-muted-foreground">Chaque série dispose de {numbers.format(annualCapacity)} numéros par entreprise et par an.
          Le compteur continue d’un mois à l’autre et repart à 1 le 1er janvier. L’aperçu ne réserve aucun numéro.</p>
        <div className="mb-4 flex flex-wrap gap-2">
          {[naming.month, nextJanuary].map(value => <Button key={value} type="button" variant={month === value ? "primary" : "outline"}
            onClick={() => setMonth(value)}>{value === naming.month ? "Ce mois" : "Simuler janvier prochain"}</Button>)}
        </div>
        {kinds.map(key => {
          const next = preview(key, draft, month, month === naming.month ? naming.counters : {});
          return <div key={key} className="border-t border-border py-4">
            <div className="flex flex-wrap justify-between gap-2">
              <span>{key === "quote" ? "Prochain devis ou avenant" : "Prochaine commande"}</span>
              <code>{next.remaining ? next.parts.join("-") : "Série épuisée"}</code>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {numbers.format(next.remaining)} sur {numbers.format(annualCapacity)} disponibles · {key === "quote"
                ? "Les devis et avenants partagent la série DEV. Une nouvelle version conserve son numéro."
                : "La validation interne attribue le numéro COM. Un brouillon ne consomme aucun numéro."}
            </p>
          </div>;
        })}
        {financeKinds.map(key => {
          const next = numberPreview(key, draft, month, month === naming.month ? naming.counters : {});
          return <div key={key} className="border-t border-border py-4">
            <div className="flex flex-wrap justify-between gap-2">
              <span>{financeSeries[key].title} · suivi interne</span>
              <code>{next.remaining ? next.parts.join("-") : "Série épuisée"}</code>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">{numbers.format(next.remaining)} sur {numbers.format(annualCapacity)} disponibles · {financeSeries[key].rule}</p>
          </div>;
        })}
        <h3 className="mt-4 font-semibold">Quelle longueur prévoir ?</h3>
        <p className="mt-2 text-sm">Prévoyez 20 caractères pour la référence, tirets compris. Avec un code entreprise de 3 caractères, 18 suffisent.</p>
        <p className="mt-2 text-sm">Pour garder des noms de fichiers lisibles, visez 80 caractères maximum, extension comprise.
          Préférez des codes courts pour les affaires, clients et fournisseurs ({rules.maximum} caractères maximum) et un objet de 20 caractères (35 maximum).</p>
      </section>}
    </fieldset>
  </form>;
}
