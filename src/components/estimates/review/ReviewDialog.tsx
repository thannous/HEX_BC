"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowRight, Check, ClipboardList, MapPinned } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { readDraftReview } from "@/app/dashboard/_actions/estimate-review";
import { guides, topics, reviewQuery, type Topic, type Card, type Report, type ReviewQuery } from "@/lib/estimates/review/contract";
import { checkOffer } from "@/lib/estimates/review/documents";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { extractOffer } from "./extract-offer";
import type { ReviewScope } from "./ReviewTools";

const phases = [
  ["Fiabiliser le chiffrage", topics.slice(0,4)],
  ["Dossier et achats", topics.slice(4,7)],
  ["Métré et réseaux", topics.slice(7)],
] as const;

type Props = ReviewScope & {
  lines: { id: string; title: string }[];
  close(): void;
  focus(id: string): void;
  prepare?(text: string): void;
  beforeSend?(): void;
  settings(): void;
};
type Term = { port?: string; franco?: string; remise?: string; absent?: boolean };
const number = (text?: string) => text?.trim() ? Number(text.trim().replace(",", ".")) : undefined;
function hundredths(value?: string) {
  if (!value?.trim()) return undefined;
  return /^\d+([.,]\d{1,2})?$/.test(value.trim()) ? Math.round(number(value)!*100) : NaN;
}
function supplierTerms(entries: Record<string, Term>) {
  return Object.entries(entries).flatMap<NonNullable<ReviewQuery["conditions"]>[number]>(([fournisseur, row]) => {
    if (row.absent) return [{ fournisseur, portCentimes: 0, indisponible: true }];
    if (!row.port && !row.franco && !row.remise) return [];
    return [{ fournisseur, portCentimes: hundredths(row.port) ?? NaN, francoCentimes: hundredths(row.franco), remiseBp: hundredths(row.remise) }];
  });
}

function ReviewBody({ projectId, versionId, token, lines, close, focus, settings, prepare, theme }: Props & { theme: Topic }) {
  const [report, setReport] = useState<Report>();
  const [local, setLocal] = useState<Card[]>([]);
  const [references, setReferences] = useState<{id:string; label:string}[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<number[]>([]);
  const [terms, setTerms] = useState<Record<string, Term>>({});
  const [inputs, change] = useState<Record<string, string>>({});
  const [last, setLast] = useState<ReviewQuery>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const cards = [...local, ...(report?.observations ?? [])];
  const relevant = checked.map(i => cards[i]).filter(Boolean);
  const [copied, setCopied] = useState(false);
  const termKey = JSON.stringify(terms);
  const [pricedTerms, setPricedTerms] = useState(termKey);
  const dirty = termKey !== pricedTerms;
  function reset() {
    request.current?.abort();
    setBusy(false); setError(""); setReport(undefined); setLocal([]); setChecked([]); setCopied(false);
  }
  function update(key: string, value: string) {
    reset(); change(prev => ({ ...prev, [key]: value }));
    if (key === "filter") setTerms({});
  }
  async function run(more = false) {
    const query = more && last ? { ...last, debut: report?.suite, empreinte: report?.empreinte } : {
      theme, recherche: inputs.filter?.trim() || undefined, decision: inputs.decision?.trim() || undefined,
      reference: inputs.reference || undefined, ligne: inputs.line || undefined, quantite: number(inputs.quantity),
      heuresParUnite: number(inputs.hours), barre: number(inputs.bar),
      entraxe: number(inputs.spacing), calorifuge: inputs.wrap === "oui", conditions: supplierTerms(terms),
    };
    const parsed = reviewQuery.safeParse(query);
    if (!parsed.success) {
      setError(theme === "achats" ? "Vérifiez les montants et indiquez le port, même nul, pour chaque fournisseur renseigné."
        : "Vérifiez les valeurs. Saisissez au plus trois décimales pour les quantités et quatre pour les cadences.");
      return;
    }
    if (!query.ligne && (query.quantite != null || (theme === "pose" && query.heuresParUnite != null))) {
      setError("Choisissez la ligne à simuler."); return;
    }
    if (!more && theme !== "achats") reset();
    setBusy(true); setError("");
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    try {
      const result = await readDraftReview({ projectId, versionId, token, query: parsed.data });
      if (signal.aborted) return;
      if ("erreur" in result) { reset(); setError(result.erreur); return; }
      if (result.references) setReferences(result.references);
      const next = result.report;
      if (more && report?.empreinte !== next.empreinte) { reset(); setError("Données modifiées. Recommencez la revue."); return; }
      if (next.version !== versionId || !sameEstimateVersionToken(next.revision, token)) { setError("La version du devis a changé."); return; }
      const extra: Card[] = [];
      if (result.facts && !more) {
        for (const file of files) {
          const document = await extractOffer(file, signal);
          for (const card of checkOffer(result.facts, document)) extra.push({ ...card, titre: file.name + " · " + card.titre });
        }
      }
      if (signal.aborted) return;
      if (more && report) setReport({ ...next, observations: [...report.observations, ...next.observations] });
      else { setReport(next); setLocal(extra); setChecked([]); setCopied(false); }
      setPricedTerms(termKey); setLast(parsed.data);
    } catch {
      if (!signal.aborted) { reset(); setError("Lecture interrompue. Vérifiez le format des pièces et relancez le contrôle."); }
    } finally { if (!signal.aborted) setBusy(false); }
  }
  function field(key: string, label: string, decimal = false) {
    return <label className="grid gap-1 text-sm">{label}
      <Input value={inputs[key] ?? ""} inputMode={decimal ? "decimal" : "text"} onChange={e => update(key, e.target.value)} />
    </label>;
  }
  function linkFor(card: Card) {
    if (card.exigence) return "/dashboard/estimates/" + versionId + "/source-review/requirements?requirementId=" + card.exigence;
    if (card.verticales) return "/dashboard/affaires/" + projectId + "/takeoff/liaisons-verticales";
    if (card.poste) return takeoffItemDetailHref({ projectId, versionId, itemId: card.poste, planKey: card.plan, jobId: card.lecture, page: card.page });
  }
  function editSupplier(id: string, patch: Term) {
    setTerms(entries => ({ ...entries, [id]: { ...entries[id], ...patch } }));
    setChecked([]); setCopied(false);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText([guides[theme][0] + " · " + token, ...(report?.limites ?? []), ...relevant.map(c =>
        [c.titre, c.constat, c.proposition].filter(Boolean).join("\n"))].join("\n\n"));
      setCopied(true);
    } catch { setError("Copie indisponible dans ce navigateur."); }
  }
  return <div className="grid min-w-0 gap-4" data-agent-hidden={theme === "offre" || theme === "detail" ? "" : undefined}>
    <p className="text-sm text-muted-foreground">{guides[theme][1]}</p>
    <div className="grid items-end gap-4 sm:grid-cols-2" data-agent-confirm="">
      {theme !== "offre" && field("filter", theme === "repetitions" ? "Feuille témoin (facultatif)" : "Mots à rechercher (facultatif)")}
      {theme === "decision" && <label>Décision à examiner<Textarea maxLength={600} value={inputs.decision ?? ""} onChange={e => update("decision", e.target.value)} /></label>}
      {theme === "pose" && references.length > 0 && <label>Comparer à une version émise<NativeSelect value={inputs.reference ?? ""} onChange={e => update("reference", e.target.value)}>
        <option value="">Ce brouillon uniquement</option>
        {references.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
      </NativeSelect></label>}
      {(theme === "pose" || theme === "decision") && <label>Ligne à simuler<NativeSelect value={inputs.line ?? ""} onChange={e => update("line", e.target.value)}>
        <option value="">{theme === "pose" ? "Comparer toutes les cadences" : "Lister les incidences sans simulation"}</option>
        {lines.map((l,i) => <option key={l.id} value={l.id}>{i+1} · {l.title}</option>)}
      </NativeSelect></label>}
      {theme === "decision" && field("quantity", "Nouvelle quantité (facultatif)", true)}
      {(theme === "pose" || theme === "detail") && field("hours", theme === "pose" ? "Nouvelle cadence (h/unité)" : "Pose du tube (h/m)", true)}
      {theme === "detail" && <>
        {field("bar", "Longueur d’une barre (m)", true)}
        {field("spacing", "Entraxe maximal des supports (m)", true)}
        <label><input type="checkbox" checked={inputs.wrap === "oui"} onChange={e => update("wrap", e.target.checked ? "oui" : "non")} /> Prévoir le calorifuge</label>
      </>}
      {theme === "offre" && <label className="grid gap-1 sm:col-span-2" data-agent-hidden="">
        PDF et Excel client · lecture locale de quatre fichiers maximum, 20 Mio chacun
        <Input type="file" accept=".xlsx,.pdf" multiple onChange={e => {
          reset(); const selected = Array.from(e.currentTarget.files ?? []);
          if (selected.length > 4 || selected.some(f => f.size > 20*1024*1024)) {
            setFiles([]); e.currentTarget.value = ""; setError("Sélectionnez jusqu’à quatre fichiers de 20 Mio maximum chacun.");
          } else setFiles(selected);
        }} />
      </label>}
      <Button type="button" disabled={busy || (theme === "decision" && !inputs.decision?.trim())} onClick={() => void run()}>
        {busy ? "Contrôle en cours…" : report ? "Recalculer" : "Lancer le contrôle"}<ArrowRight />
      </Button>
    </div>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {report && <>
      <div className="grid gap-1 rounded-control bg-surface-subtle p-4 text-sm" role="status">
        <strong>{report.total + local.length} élément(s) · {report.devise}</strong>
        {report.limites.map((note, i) => <p key={i}>{note}</p>)}
        {dirty && <p className="font-semibold text-danger">Les conditions ont changé. Recalculez les paniers.</p>}
        {theme === "offre" && <p>Relisez les images, les coordonnées, le logo, les indices et la pagination sur les originaux.</p>}
      </div>
      {(theme === "contradictions" || theme === "decision") && <div className="flex flex-wrap items-center gap-4">
        <Link className="underline" href={"/dashboard/estimates/" + versionId + "/source-review/requirements"}>Vérifier le CCTP</Link>
        {prepare && theme === "decision" && relevant.length > 0 && <Button type="button" size="sm" data-agent-confirm=""
          onClick={() => prepare(inputs.decision.trim())}>Proposer la décision dans les précisions</Button>}
        <Button type="button" size="sm" variant="outline" onClick={settings}>Ouvrir les précisions</Button>
      </div>}
      {["detail","reseaux","repetitions"].includes(theme) && <Link className="flex items-center gap-2 underline" href={"/dashboard/affaires/" + projectId + "/takeoff"}><MapPinned size={16}/>Ouvrir les métrés</Link>}
      {!cards.length && <p>Aucun élément à présenter dans ce périmètre. Vérifiez les sources disponibles.</p>}
      {cards.map((card, i) => {
        const href = linkFor(card);
        const supplier = card.fournisseur;
        if (dirty && !supplier) return null;
        return <article className="grid gap-2 border-b border-border pb-4 [overflow-wrap:anywhere]" key={i}>
          <div className="flex items-start gap-2">
            {card.niveau !== "info" && <AlertCircle aria-label={card.niveau === "alerte" ? "Alerte" : "À vérifier"} className="mt-1 size-4 shrink-0 text-danger" />}
            <h3 className="font-semibold">{card.titre}</h3>
          </div>
          <p className="whitespace-pre-line text-sm">{card.constat}</p>
          {card.proposition && <p className="whitespace-pre-line rounded-control bg-surface-subtle p-4">Proposition à confirmer · {card.proposition}</p>}
          {supplier ? <fieldset className="grid gap-2 sm:grid-cols-3" disabled={busy} data-agent-confirm="">
            {(["port","franco","remise"] as const).map(key => <label key={key}>{key === "remise" ? "Remise (%)" : key === "port" ? "Port HT" : "Franco HT"}
              <Input inputMode="decimal" value={terms[supplier]?.[key] ?? ""} onChange={e => editSupplier(supplier, { [key]: e.target.value })} /></label>)}
            <label><input type="checkbox" checked={terms[supplier]?.absent ?? false} onChange={e => editSupplier(supplier, { absent: e.target.checked })} /> Indisponible</label>
          </fieldset> : <div className="flex flex-wrap items-center gap-4" data-agent-confirm="">
            <label><input type="checkbox" checked={checked.includes(i)} onChange={e => {
              setChecked(e.target.checked ? [...checked,i] : checked.filter(n => n !== i)); setCopied(false);
            }} /> Retenir pour la revue</label>
            {card.ligne && <Button variant="link" size="sm" onClick={() => focus(card.ligne!)}>Voir la ligne</Button>}
            {href && <Link href={href} className="underline">{card.exigence ? "Voir l’exigence" : "Voir le métré"}</Link>}
          </div>}
        </article>;
      })}
      {report.suite != null && !dirty && <Button variant="outline" disabled={busy} onClick={() => void run(true)}>Afficher la suite</Button>}
      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface py-2" data-agent-confirm="">
        <span className="text-xs text-muted-foreground">Sélection temporaire · {checked.length} retenu(s)</span>
        <Button variant="outline" size="sm" disabled={!checked.length || dirty || busy} onClick={() => void copy()}>
          {copied ? <Check /> : <ClipboardList />}{copied ? "Copié" : "Copier la sélection"}
        </Button>
      </div>
    </>}
    <Button variant="ghost" size="sm" onClick={close}>Fermer la revue</Button>
  </div>;
}

export function ReviewDialog(props: Props) {
  const [theme, setTheme] = useState<Topic>("risques");
  const phase = phases.findIndex(([,group]) => group.includes(theme));
  return <Dialog open onOpenChange={open => { if (!open) props.close(); }}>
    <DialogContent size="xl" data-agent-confirm="">
      <DialogHeader>
        <DialogTitle>Revue du chiffrage</DialogTitle>
        <DialogDescription>Contrôlez le brouillon enregistré. Les simulations ne modifient ni les prix ni les quantités.</DialogDescription>
      </DialogHeader>
      {props.beforeSend && <Button type="button" variant="outline" className="self-start" onClick={() => {
        props.close();
        props.beforeSend?.();
      }}>Revoir le chiffrage avec l’IA</Button>}
      <Tabs value={String(phase)} onValueChange={value => {
        if (typeof value === "string" && phases[Number(value)]) setTheme(phases[Number(value)][1][0]);
      }}>
        <TabsList aria-label="Phases de la revue" className="w-full flex-wrap group-data-horizontal/tabs:h-auto">
          {phases.map(([title], i) => <TabsTrigger key={title} value={String(i)}>{i+1} · {title}</TabsTrigger>)}
        </TabsList>
        {phases.map(([title, group], i) => <TabsContent key={title} value={String(i)} className="grid gap-4">
          {i === phase && <>
            <NativeSelect aria-label="Contrôle à effectuer" value={theme} onChange={event => setTheme(event.target.value as Topic)}>
              {group.map(t => <option key={t} value={t}>{guides[t][0]}</option>)}
            </NativeSelect>
            <ReviewBody key={theme} {...props} theme={theme} />
          </>}
        </TabsContent>)}
      </Tabs>
    </DialogContent>
  </Dialog>;
}
