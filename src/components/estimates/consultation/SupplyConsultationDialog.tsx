"use client";

import { uiString } from "@/components/i18n/ui-copy";
import { ProductEditLink } from "@/components/products/ProductEditLink";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import useSWR from "swr";
import { loadBook } from "@/lib/estimates/consultation/catalogue-actions";
import { sellerFor } from "@/lib/estimates/consultation/net-prices";
import { ArrowRight, RefreshCw } from "lucide-react";
import { V3SiteCostDialog } from "@/components/estimates/v3/V3SiteCostControl";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { isValidDateOnly } from "@/lib/date-only";
import { useAutoSaveNavigationGuard } from "@/hooks/useAutoSaveNavigationGuard";
import {
  changesSince, createBatch, decision, manualNeed, provisionalDpgf, toDraftLine, type Workspace,
} from "@/lib/estimates/consultation/drafts";
import { consultationNeeds, sourceIdentity, type Item } from "@/lib/estimates/consultation/needs";
import { readSupplyConsultation } from "@/lib/estimates/consultation/read";
import { localDay } from "@/lib/estimates/kit-price-sources";
import { plural } from "@/lib/text/plural";
import { displayUnit } from "@/lib/units/display";
import { emptyArticle, hasArticleInput, SupplyNeeds } from "./SupplyNeeds";
import { BatchPicker, batchTitle, sameGroup } from "./BatchList";
import { RequestSelection, selectionRows } from "./RequestSelection";
import { ConsultationSteps, type Step } from "./ConsultationSteps";
import { ConsultationCosts, type ApplyCosts } from "./ConsultationCosts";
import { SupplierDrafts, type ProposedCost } from "./SupplierDrafts";
import { describeQuote, storeQuote } from "./quote-files";
import { loadConsultation, synchronizer, type SyncState } from "./sync";

type Snapshot = Awaited<ReturnType<typeof readSupplyConsultation>>;
type Props = {
  reviewLines?: string[];
  versionId: string; items: readonly Item[]; numbers: Readonly<Record<string, string>>;
  onPatchItem?: ComponentProps<typeof V3SiteCostDialog>["onPatchItem"];
  onApplyCosts?: ApplyCosts;
  inline?: boolean; projectId?: string;
  accountScope?: string;
  closeGuard?: { current: () => Promise<boolean> };
  onClose: () => void; onFocus?: (id: string) => void;
};
const failure = "Impossible de relire le brouillon et les métrés. Vérifiez votre connexion et vos droits.";
type Remote = Awaited<ReturnType<typeof loadConsultation>>;

export default function SupplyConsultationDialog(props: Props) {
  const { versionId, onClose, accountScope } = props;
  const [snapshot, setSnapshot] = useState<{ data: Snapshot; remote: Remote }>();
  const ownGuard = useRef<() => Promise<boolean>>(async () => true);
  const beforeClose = props.closeGuard ?? ownGuard;
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    readSupplyConsultation(versionId).then(async data => {
      if (accountScope && data.scope !== accountScope + "/" + versionId) throw new Error(failure);
      return { data, remote: await loadConsultation(versionId, data.scope) };
    })
      .then(result => { if (current) setSnapshot(result); },
      () => { if (current) setError(failure); });
    return () => { current = false; };
  }, [versionId, attempt, accountScope]);
  const content = snapshot ? <Workshop key={snapshot.data.scope + attempt} {...props} initial={snapshot.data} remote={snapshot.remote}
    beforeClose={beforeClose} reload={() => { setSnapshot(undefined); setAttempt(n => n + 1); }} /> : error ?
    <Alert variant="danger" action={
      <Button type="button" variant="outline" size="sm" onClick={() => { setError(""); setAttempt(n => n + 1); }}>Réessayer</Button>
    }>{error}</Alert>
    : <p role="status" className="text-sm text-muted-foreground">Lecture des besoins et des tarifs…</p>;
  if (props.inline) return content;
  return <Dialog open onOpenChange={open => { if (!open) void beforeClose.current().then(ok => { if (ok) onClose(); }); }}>
    <DialogContent size="xl" className="sm:max-w-5xl">
      <DialogHeader>
        <DialogTitle>Prix d&apos;achat et consultations</DialogTitle>
        <DialogDescription>Rien n&apos;est envoyé ni commandé. Le devis ne change pas.</DialogDescription>
      </DialogHeader>
      {content}
    </DialogContent>
  </Dialog>;
}

function Workshop({ initial, projectId, reviewLines, items, numbers, onClose, onFocus, versionId, onPatchItem, remote, beforeClose, reload, inline, onApplyCosts }: Props & {
  initial: Snapshot; remote: Remote; beforeClose: { current: () => Promise<boolean> }; reload: () => void;
}) {
  const mounted = useRef(false);
  const editorItems = useRef(items);
  useLayoutEffect(() => {
    mounted.current = true;
    editorItems.current = items;
    return () => { mounted.current = false; };
  }, [items]);
  const [syncState, setSyncState] = useState<SyncState>();
  const [sync] = useState(() => synchronizer(versionId, initial.scope, remote, setSyncState));
  const status = syncState ?? sync.status;
  const [work, setWork] = useState(sync.initial);
  const attaching = useRef(false);
  const currentWork = useRef(work);
  // Keep a partially typed article across steps without saving it as a selected supply.
  const [manual, setManual] = useState(emptyArticle);
  const unfinished = hasArticleInput(manual);
  const [keep, setKeep] = useState(sync.keep);
  const [storageFailed, setStorageFailed] = useState(false);
  useEffect(() => {
    beforeClose.current = async () => !attaching.current && (await sync.flush() || !sync.unsaved() ||
      window.confirm("Les dernières modifications ne sont pas enregistrées sur votre compte. Fermer quand même ?"));
    const flush = () => { void sync.flush(); };
    const warn = (event: BeforeUnloadEvent) => { if (attaching.current || sync.unsaved()) event.preventDefault(); };
    window.addEventListener("online", flush);
    window.addEventListener("beforeunload", warn);
    document.addEventListener("visibilitychange", flush);
    flush();
    return () => {
      beforeClose.current = async () => true;
      window.removeEventListener("online", flush);
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("visibilitychange", flush);
      flush();
    };
  }, [sync, beforeClose]);
  const [data, setData] = useState(initial);
  // data.today is the catalogue's UTC reference. Deadlines and offers follow the estimator's calendar.
  const today = localDay();
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  useAutoSaveNavigationGuard({
    enabled: uploading, hasPendingChanges: uploading, isSaving: uploading,
    onBlockedNavigation: () => setNotice("Attendez la fin de l'enregistrement du devis avant de quitter la consultation."),
  });
  const locked = pending || status === "legacy" || status === "conflict";
  const [proposal, setProposal] = useState<ProposedCost>();
  const [linked] = useState(() => {
    if (inline || reviewLines) return -1;
    const query = new URLSearchParams(window.location.search).get("reprise");
    return work.batches.findIndex(b => b.created === query);
  });
  const preparing = work.preparation && work.preparation.index < work.batches.length ? work.preparation : undefined;
  const [tab, showTab] = useState<Step>(() => {
    if (linked >= 0) return new URLSearchParams(window.location.search).has("ecarts") ? "offers" : "costs";
    if (!inline || !work.batches.length || preparing) return "needs";
    return new URLSearchParams(window.location.search).get("suivi") === "1" ? "offers" : "drafts";
  });
  const [index, setIndex] = useState(linked < 0 ? preparing?.index ?? work.batches.length - 1 : linked);
  const title = preparing?.index === index ? preparing.title : work.batches[index]?.title ?? "";
  const body = useRef<HTMLDivElement>(null);
  // The dialog scrolls its own body. On the affaire page the document scrolls
  // instead, independently for each step of the selected consultation.
  const positions = useRef(new Map<string, number>());
  function setTab(next: Step) {
    if (inline) positions.current.set(index + "/" + tab, window.scrollY);
    showTab(next);
  }
  useLayoutEffect(() => {
    if (!inline || !positions.current.size) return;
    const top = positions.current.get(index + "/" + tab) ?? 0;
    if (window.scrollY !== top) window.scrollTo({ top, behavior: "instant" });
  }, [index, inline, tab]);
  useLayoutEffect(() => { if (!inline && body.current) body.current.scrollTop = 0; }, [inline, tab, index, notice]);
  const batch = work.batches[index];
  const latest = batch && work.batches.findLast(b => sameGroup(batch, b));
  const names = work.names ?? latest?.recipients.map(r => r.supplier).join(" ; ") ?? "";
  const deadline = work.deadline ?? latest?.recipients[0].deadline ?? "";
  function change(patch: Partial<Workspace>) {
    const next = { ...work, ...((tab === "needs" || tab === "prepare") && !patch.batches
      ? { preparation: { index, title } } : {}), ...patch };
    currentWork.current = next;
    setWork(next);
    setStorageFailed(!sync.change(next, keep));
  }
  async function resolve(useLocal: boolean) {
    if (status !== "legacy" && !window.confirm(useLocal ? "Remplacer la consultation du compte par cette copie locale ? Les offres, notes et liens vers les devis absents de cette copie seront perdus."
      : "Abandonner les modifications locales et ouvrir la consultation enregistrée sur votre compte ?")) return;
    setPending(true);
    try { if (await sync.resolve(useLocal)) reload(); }
    catch { setNotice(failure); }
    finally { setPending(false); }
  }
  async function ready() {
    setPending(true);
    setNotice("");
    try {
      const current = await readSupplyConsultation(versionId);
      if (!mounted.current) return false;
      if (current.scope !== data.scope) { onClose(); return false; }
      if (!await sync.verify() || !mounted.current) return false;
      if (JSON.stringify(current) !== JSON.stringify(data)) {
        setData(current);
        setNotice("Les sources ont changé. Vérifiez les écarts puis confirmez à nouveau.");
        return false;
      }
      if (today !== localDay()) {
        setNotice("Le jour a changé. Vérifiez les dates de réponse et d'offre.");
        return false;
      }
      return true;
    } catch { setNotice(failure); return false; }
    finally { setPending(false); }
  }
  const browsing = tab === "drafts" || tab === "offers" || tab === "costs";
  const viewingSaved = inline && batch && preparing?.index !== index;
  const historical = inline && batch && batch !== latest;
  const whole = browsing || viewingSaved ? batch?.whole ?? work.whole : work.whole;
  const needs = useMemo(() => [...consultationNeeds(data.groups, whole, data), ...work.manual.map(manualNeed)],
    [data, whole, work.manual]);
  const savedSelection = useMemo(() => viewingSaved ? selectionRows(batch, needs) : null, [batch, needs, viewingSaved]);
  const selected = needs.filter(n => decision(n, work.choices).selected);
  const suppliers = [...new Set(selected.flatMap(n => n.lines.flatMap(l => l.cost.supplier ?? [])))];
  const lines = needs.flatMap(need => {
    const choice = decision(need, work.choices);
    return choice.selected ? [toDraftLine(need, choice.amount)] : [];
  });
  const requiresConsent = !work.early && selected.some(provisionalDpgf);
  const account=data.scope.split("/").slice(0,2).join("/");
  const {data:directory}=useSWR(tab==="prepare" ? ["seller-directory",account] : null,()=>loadBook(account,[]),{shouldRetryOnError:false});
  const recipients = names.split(/[;\n]/).map(s => s.trim()).filter(Boolean);
  const validRecipients = recipients.length > 0 && recipients.every(s => s.length <= 120) &&
    new Set(recipients.map(s => s.toLocaleLowerCase("fr"))).size === recipients.length;
  const changes = latest ? changesSince(latest, needs) : [];
  const editable = !!batch && latest === batch && !changes.length && batch.currency === data.currency;
  async function attachQuote(supplierIndex: number, file: File) {
    const recipient = batch?.recipients[supplierIndex];
    if (!editable || !recipient || locked || attaching.current)
      throw new Error("Enregistrement indisponible pour cette consultation.");
    attaching.current = true;
    setUploading(true);
    setNotice("");
    setPending(true);
    try {
      const quote = await describeQuote(file);
      const files = recipient.quoteFiles ?? [];
      const changed = () => !mounted.current || work !== currentWork.current;
      if (changed() || !await sync.verify() || changed())
        throw new Error("Vérifiez la version de votre consultation avant de joindre le devis.");
      if (files.some(f => f.hash === quote.hash)) return "Ce devis est déjà joint.";
      if (files.length >= 20) throw new Error("Limite de 20 devis par fournisseur pour cette version.");
      await storeQuote(data.scope, quote, file);
      if (changed()) throw new Error("Consultation modifiée. Joignez à nouveau le devis.");
      const recipients = batch.recipients.map((r, i) => i === supplierIndex
        ? { ...r, quoteFiles: [...files, quote] } : r);
      change({ batches: work.batches.map((b, n) => n === index ? { ...b, recipients } : b) });
      if (!await sync.flush()) return "Fichier transféré. Rattachement à la consultation non confirmé.";
      return "Devis enregistré.";
    } finally {
      attaching.current = false;
      if (mounted.current) { setPending(false); setUploading(false); setNotice(""); }
    }
  }
  function selectBatch(n: number, next: typeof tab) {
    setIndex(n);
    setTab(next);
    setNotice("");
  }
  function startNew() {
    if ((preparing || unfinished) && !window.confirm("Remplacer la préparation en cours ? Les consultations déjà créées restent disponibles.")) return;
    setManual(emptyArticle);
    change({ preparation: { index: -1, title: "" }, whole, names: "", deadline: "", early: false, choices: Object.fromEntries(needs.map(need =>
      [need.key, { ...decision(need, work.choices), selected: false }])) });
    selectBatch(-1, "needs");
    // A new draft must not inherit the previous draft's scroll position.
    for (const key of positions.current.keys()) if (key.startsWith("-1/")) positions.current.delete(key);
  }
  function revise(next: "needs" | "prepare" = "needs") {
    if ((!browsing && !savedSelection) || !latest) { setTab(next); return; }
    if (locked) return;
    const currentIndex = work.batches.indexOf(latest);
    if (preparing?.index === currentIndex) { selectBatch(currentIndex, next); return; }
    if ((preparing || unfinished) && !window.confirm("Remplacer la préparation en cours par cette révision ?")) return;
    setManual(emptyArticle);
    const revisionWhole = latest.whole ?? whole;
    const revisionNeeds = revisionWhole === whole ? needs :
      [...consultationNeeds(data.groups, revisionWhole, data), ...work.manual.map(manualNeed)];
    const original = new Map(latest.lines.map(l => [l.key, l]));
    change({ preparation: { index: currentIndex, title: latest.title ?? "" }, whole: latest.whole ?? whole,
      names: latest.recipients.map(r => r.supplier).join(" ; "), deadline: latest.recipients[0].deadline, early: false,
      choices: Object.fromEntries(revisionNeeds.map(n => {
        const old = original.get(n.key), current = decision(n, {});
        return [n.key, { ...current, selected: !!old,
          amount: old?.basis === current.basis ? String(old.quantity).replace(".", ",") : current.amount }];
      })) });
    selectBatch(currentIndex, next);
  }
  const priced = new Map(items.filter(i => i.version_id === versionId && i.item_type === "line" && i.pricing_status === "priced")
    .map(i => [i.id, i]));
  const targets = new Set(needs.flatMap(n => {
    if (n.kind === "Kit" || n.issue || n.lines.length !== 1) return [];
    const line = n.lines[0], item = priced.get(line.id);
    return item && line.identity === sourceIdentity(item) ? [line.id] : [];
  }));
  const target = proposal && targets.has(proposal.id) ? priced.get(proposal.id) : null;

  async function prepare() {
    const validated = lines.filter(l => l != null);
    if (unfinished || requiresConsent || !validated.length || validated.length !== lines.length || !validRecipients || !isValidDateOnly(deadline) ||
      deadline < today || !await ready()) return;
    const next = createBatch(validated,
      recipients, deadline, data.currency, needs, latest, work.batches);
    if(directory)for(const r of next.recipients)r.supplierId=sellerFor(directory,r.supplier)?.id;
    next.title = title.trim() || undefined;
    next.whole = work.whole;
    next.group = latest ? latest.group : crypto.randomUUID();
    change({ batches: [...work.batches, next], preparation: undefined });
    setManual(emptyArticle);
    setIndex(work.batches.length);
    setTab("drafts");
  }

  const refresh = <Button className="ml-auto" type="button" variant="ghost" disabled={pending}
    leftIcon={<RefreshCw aria-hidden="true" />} onClick={async () => { if (await ready()) setNotice("Sources à jour."); }}>Relire les sources</Button>;
  const canSelect = selected.length > 0 && !lines.includes(null);
  const prepareLabel = tab === "needs" ? "Revoir la sélection" : latest ? "Confirmer la nouvelle version"
    : inline ? recipients.length > 1 ? "Préparer les brouillons" : "Préparer le brouillon" : "Valider les quantités et préparer";
  const steps = [
    { id: "needs", label: "Besoins", count: savedSelection?.length ?? needs.length },
    { id: "prepare", label: "Préparation", count: savedSelection ? batch.lines.length : selected.length },
    { id: "drafts", label: (inline && !batch) || batch?.recipients.every(r => r.requested) ? "Demandes envoyées" : "Brouillons", disabled: !inline && !latest },
    { id: "offers", label: "Réponses et comparaison", disabled: !inline && !latest },
    { id: "costs", label: "Kits et prix", disabled: !inline && !latest },
  ] as const;
  // The page shares the viewport with the shell. The dialog scrolls inside its own frame.
  const actionBarPosition = inline
    ? "md:sticky md:bottom-(--shell-bottom-offset) md:z-10 mt-(--assistant-band-room,0px)"
    : "md:sticky bottom-0";
  return <DialogBody ref={body} className={inline ? "min-w-0" : "overflow-y-auto overscroll-contain"}>
    <div className="flex flex-wrap items-center gap-2">
      {inline && work.batches.length > 0 && <BatchPicker batches={work.batches} index={index}
        pending={pending} select={n => selectBatch(n, tab)} />}
      {inline && savedSelection && tab !== "drafts" && !historical && batch.recipients.some(r => !r.requested) &&
        <Button type="button" disabled={pending} onClick={() => {
          positions.current.delete(index + "/drafts");
          setTab("drafts");
        }}>Voir le mail</Button>}
      {work.batches.length > 0 && <Button type="button" disabled={locked}
        variant="outline" onClick={startNew}>Nouvelle consultation</Button>}
      {historical && latest && <Button type="button" variant="outline" disabled={pending}
        onClick={() => selectBatch(work.batches.indexOf(latest), tab)}>Voir la dernière version</Button>}
      {!historical && (browsing || savedSelection) && latest && (!inline || preparing?.index !== index) && <Button type="button" disabled={locked}
        variant="outline" onClick={() => revise(tab === "prepare" ? "prepare" : "needs")}>Réviser la demande</Button>}
      {preparing && (browsing || preparing.index !== index) && <Button type="button" variant="outline" disabled={pending}
        onClick={() => selectBatch(preparing.index, "needs")}>Reprendre la préparation</Button>}
      {!inline && !browsing && !latest && !!work.batches.length && <Button type="button" variant="ghost"
        onClick={() => selectBatch(work.batches.length - 1, "drafts")}>Mes consultations</Button>}
      {refresh}
    </div>
    <ConsultationSteps projectId={projectId} inline={inline} steps={steps} current={tab} pending={pending}
      select={id => { if (!inline && (id === "needs" || id === "prepare")) revise(id); else setTab(id); }} />
    <div className="min-w-0 space-y-4">
    {!inline && browsing && batch && <h2 className="text-xl font-semibold">{batchTitle(batch)}</h2>}
    <div className="flex flex-wrap items-center gap-2 text-xs" role="status">


      {status === "saved" && "Consultation enregistrée sur votre compte."}
      {status === "saving" && "Enregistrement en cours…"}
      {status === "failed" && <>Enregistrement impossible. Gardez cet onglet ouvert.
        <Button type="button" variant="outline" onClick={() => void sync.flush()}>Réessayer</Button></>}
      {status === "tooLarge" && "Consultation trop volumineuse. Réduisez la taille des logos avant de réessayer."}
      {status === "legacy" && <>Ce brouillon est uniquement sur cet appareil.
        <Button type="button" variant="outline" disabled={pending} onClick={() => void resolve(true)}>Enregistrer sur mon compte</Button></>}
      {status === "conflict" && <>Une autre version existe sur votre compte ({sync.other()?.names || "sans fournisseur"}, {plural(sync.other()?.batches.length ?? 0, "version")}). Elle n&apos;a pas été remplacée.
        <Button type="button" variant="outline" disabled={pending} onClick={() => void resolve(false)}>Charger la version du compte</Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => void resolve(true)}>Garder cette copie</Button></>}
    </div>
    {!inline && <label className="flex items-center gap-2 text-xs">
      <input type="checkbox" checked={keep} disabled={locked} onChange={e => {
        const ok = sync.preference(e.target.checked);
        setStorageFailed(!ok);
        if (ok) setKeep(e.target.checked);
      }} />
      Garder brouillons et offres sur cet appareil après fermeture. À éviter sur un poste partagé.
    </label>}
    {storageFailed && <p role="alert">Copie locale indisponible ou modifiée dans une autre fenêtre.</p>}
    {notice && <p role="status">{notice}</p>}
    {historical && <p className="text-sm text-muted-foreground">Ancienne version du {new Date(batch.created).toLocaleString("fr-FR")} - Lecture seule</p>}
    {!historical && !!changes.length && <Alert role="alert" variant="warning">
      <AlertTitle>Consultation à actualiser</AlertTitle>
      {changes.map((c, i) => <p key={i}>{uiString(c)}</p>)}
      <p>Quantités changées : confirmez-les dans Besoins.</p>
    </Alert>}
    <fieldset disabled={locked} className="min-w-0 space-y-4">
      {inline && browsing && !batch && <div className="space-y-2 rounded-card border border-border bg-surface p-4">
        <h2 className="text-lg font-semibold">{tab === "drafts" ? "Aucune demande envoyée" : tab === "offers" ? "Aucune réponse reçue" : "Aucun prix à vérifier"}</h2>
        <Button type="button" variant="outline" onClick={() => setTab("prepare")}>Voir la préparation</Button>
      </div>}
      {savedSelection && !browsing && <RequestSelection key={index} batch={batch} rows={savedSelection} prepare={tab === "prepare"} />}
      {!savedSelection && tab === "needs" && <>
        {!inline && data.note && <p className="text-xs">{data.note}</p>}
        <SupplyNeeds manual={manual} setManual={setManual} inline={inline} projectId={projectId} note={data.note}
          reviewLines={reviewLines} needs={needs} groups={data.groups} numbers={numbers} today={data.today} currency={data.currency}
          work={work} change={change} focus={onFocus ? async id => { if (await beforeClose.current()) { onClose(); onFocus(id); } } : undefined} />
      </>}
      {!savedSelection && tab === "prepare" && <>
        {inline ? <h2 className="text-lg font-semibold">Préparez la demande de prix</h2> : <h3 className="font-semibold">Tous les articles sélectionnés, filtres levés</h3>}
        {unfinished && <div className="flex flex-wrap items-center gap-2 rounded-control border border-warning p-2 text-sm" role="status">
          <p>Un article en cours de saisie ne figure pas dans la sélection.</p>
          <Button type="button" variant="outline" onClick={() => setTab("needs")}>Terminer la saisie</Button>
          <Button type="button" variant="ghost" onClick={() => setManual(emptyArticle)}>Abandonner la saisie</Button>
        </div>}
        {inline && !unfinished && <Button type="button" variant="link" onClick={() => setTab("needs")}>
          {selected.length ? "Modifier les articles et les quantités" : "Choisir des articles"}
        </Button>}
        {selected.map(n => {
          const choice = decision(n, work.choices);
          return <div key={n.key} className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked onChange={() => change({ choices: { ...work.choices, [n.key]: { ...choice, selected: false } } })} />
              {n.kind !== "Kit" && n.lines[0]?.code && <span className="font-mono text-xs text-primary">{n.lines[0].code}</span>}{n.title} - {choice.amount || "À préciser"} {displayUnit(n.unit)}
              {!n.catalogue && <> - {provisionalDpgf(n) ? "DPGF provisoire" : n.measured != null ? "Métré" : n.kind === "Hors catalogue" ? "Manuel" : "Chiffrage"}</>}
            </label>
            {n.catalogue && <ProductEditLink productId={n.catalogue.id}>{n.catalogue.reference}</ProductEditLink>}
          </div>;
        })}
        {!!suppliers.length && <div>Fournisseurs des prix existants {suppliers.map(s => <Button type="button" key={s}
          variant="outline" disabled={recipients.includes(s)} onClick={() => change({ names: [...recipients, s].join(" ; ") })}>{s}</Button>)}</div>}
      </>}
      {inline && !savedSelection && tab === "needs" && needs.length > 0 && <div data-page-bottom-band=""
        className={`${actionBarPosition} flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface p-2`}>
        <p role="status" className="text-sm">{selected.length === 0 ? "Cochez au moins un article pour continuer."
          : plural(selected.length, "article sélectionné", "articles sélectionnés")}</p>
        <span className="text-xs text-muted-foreground">Après préparation, ouvrez le tableau des prix nets dans « Réponses et comparaison ».</span>
        {lines.includes(null) && <p className="text-sm text-danger">Complétez ou décochez les articles incomplets.</p>}
        <Button type="button" disabled={!canSelect} onClick={() => setTab("prepare")}
          rightIcon={<ArrowRight aria-hidden="true" />}>Choisir les fournisseurs</Button>
      </div>}
      {!savedSelection && (tab === "prepare" || (!inline && tab === "needs")) && <>
        <label className="block text-xs">Nom de la consultation
          <Input aria-label="Nom de la consultation" maxLength={120} value={title} placeholder="Famille ou besoin à consulter (facultatif)" onChange={e => change({ preparation: { index, title: e.target.value } })} />
        </label>
        {selected.some(provisionalDpgf) && <label className="flex gap-2 text-sm"><input type="checkbox" checked={!!work.early}
          onChange={e => change({ early: e.target.checked })} />Consulter avant métré sur DPGF provisoire (quantités du chiffrage à rapprocher)</label>}
        <div data-page-bottom-band={inline ? "" : undefined}
          className={`${actionBarPosition} flex flex-wrap items-end gap-2 border-t border-border bg-surface py-2`}>
          {!!directory?.sellers.length && <NativeSelect wrapperClassName="max-w-56" aria-label="Ajouter un fournisseur du catalogue"
            value="" onChange={e=>change({names:[...recipients,e.target.value].join(" ; ")})}>
            <option value="" disabled>Ajouter un fournisseur…</option>
            {directory.sellers.map(s=><option key={s.id} disabled={recipients.includes(s.name)||/[;\n]/.test(s.name)||!sellerFor(directory,s.name)}>{s.name}</option>)}
          </NativeSelect>}
          <label className="min-w-0 grow text-xs">Fournisseurs séparés par un point-virgule
            <Input placeholder="Fournisseur A ; Fournisseur B" value={names} onChange={e => change({ names: e.target.value })} /></label>
          <label className="text-xs">Réponse souhaitée
            <Input type="date" min={today} value={deadline} onChange={e => change({ deadline: e.target.value })} /></label>
          <Button type="button" disabled={!lines.length || (tab === "prepare" && (unfinished || requiresConsent || !validRecipients || lines.includes(null) || !isValidDateOnly(deadline) || deadline < today))}
            onClick={() => { if (tab === "needs") setTab("prepare"); else void prepare(); }}>
            {prepareLabel}{!inline && " (" + lines.length + ")"}
          </Button>
          {inline && (!names.trim() || !isValidDateOnly(deadline) || deadline < today) &&
            <p className="w-full text-xs text-muted-foreground">Indiquez au moins un fournisseur et une date de réponse à partir d&apos;aujourd&apos;hui.</p>}
          {names && !validRecipients && <p className="w-full text-xs text-danger">Indiquez des noms distincts de 120 caractères maximum.</p>}
          {lines.includes(null) && <p className="w-full text-xs text-danger">Complétez ou décochez les besoins incomplets, y compris dans les autres lots.</p>}
        </div>
      </>}
      {browsing && batch && <>
        {!inline && <NativeSelect aria-label="Historique des consultations" value={index} onChange={e => selectBatch(Number(e.target.value), tab)}>
          {work.batches.map((b, n) => <option key={n} value={n}>{batchTitle(b)} - {new Date(b.created).toLocaleString("fr-FR")}</option>)}
        </NativeSelect>}
        {!editable && !historical && <p>Version en lecture seule</p>}
        {tab === "costs" ? <ConsultationCosts key={index} numbers={numbers} maxOperations={data.maxOperations} versionId={versionId} batch={batch} needs={needs}
          today={today} editable={editable} inline={inline} items={items} ready={ready}
          apply={onApplyCosts} onClose={onClose} /> :
        <SupplierDrafts deal={{versionId, needs, items, apply:onApplyCosts, inline, maxOperations:data.maxOperations, onClose}}
          scope={data.scope} offers={tab === "offers"} key={index} editable={editable} ready={ready} today={today} batch={batch} currency={batch.currency}
          attach={attachQuote}
          update={next => change({ batches: work.batches.map((b, n) => n === index ? next : b) })}
          canApply={id => !!onPatchItem && data.currency === "EUR" && targets.has(id)} onOffer={setProposal} />}
        {tab === "offers" && <Button type="button" onClick={() => setTab("costs")}>Vérifier les kits et les prix</Button>}
      </>}
    </fieldset>
    </div>
    {target && proposal && onPatchItem && <V3SiteCostDialog item={target} open isReadOnly={!editable} proposal={proposal}
      onClose={() => setProposal(undefined)} onPatchItem={async (id, patch, options) => {
        if (id !== target.id || !await ready()) return;
        if (!editorItems.current.some(item => item.id === id && sourceIdentity(item) === sourceIdentity(target))) {
          setNotice("La ligne a changé. Vérifiez à nouveau la reprise.");
          return;
        }
        onPatchItem(id, patch, options);
        onClose();
      }} />}
  </DialogBody>;
}
