"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { V3SiteCostDialog } from "@/components/estimates/v3/V3SiteCostControl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { isValidDateOnly } from "@/lib/date-only";
import {
  changesSince, createBatch, decision, manualNeed, provisionalDpgf, toDraftLine, type Workspace,
} from "@/lib/estimates/consultation/drafts";
import { consultationNeeds, sourceIdentity, type Item } from "@/lib/estimates/consultation/needs";
import { readSupplyConsultation } from "@/lib/estimates/consultation/read";
import { localDay } from "@/lib/estimates/kit-price-sources";
import { SupplyNeeds } from "./SupplyNeeds";
import { SupplierDrafts, type ProposedCost } from "./SupplierDrafts";
import { openWorkspace } from "./workspace";

type Snapshot = Awaited<ReturnType<typeof readSupplyConsultation>>;
type Props = {
  versionId: string; items: readonly Item[]; numbers: Readonly<Record<string, string>>;
  onPatchItem: ComponentProps<typeof V3SiteCostDialog>["onPatchItem"];
  onClose: () => void; onFocus?: (id: string) => void;
};
const failure = "Impossible de relire le brouillon et les métrés. Vérifiez vos droits et réessayez.";
const empty = (): Workspace => ({ whole: [], choices: {}, manual: [], batches: [] });

export default function SupplyConsultationDialog(props: Props) {
  const { versionId, onClose } = props;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    readSupplyConsultation(versionId).then(data => { if (current) setSnapshot(data); },
      () => { if (current) setError(failure); });
    return () => { current = false; };
  }, [versionId, attempt]);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent size="xl" className="sm:max-w-5xl">
      <DialogHeader>
        <DialogTitle>Prix d’achat et consultations</DialogTitle>
        <DialogDescription>Quantités du brouillon enregistré et du métré retenu. La préparation ne modifie ni le devis ni le catalogue. Aucun envoi ni commande.</DialogDescription>
      </DialogHeader>
      {snapshot ? <Workshop key={snapshot.scope} {...props} initial={snapshot} /> : error ?
        <p role="alert">{error} <Button type="button" onClick={() => { setError(""); setAttempt(n => n + 1); }}>Réessayer</Button></p>
        : <p role="status">Lecture des besoins et des tarifs…</p>}
    </DialogContent>
  </Dialog>;
}

function Workshop({ initial, items, numbers, onClose, onFocus, versionId, onPatchItem }: Props & { initial: Snapshot }) {
  const mounted = useRef(false);
  const editorItems = useRef(items);
  useLayoutEffect(() => {
    mounted.current = true;
    editorItems.current = items;
    return () => { mounted.current = false; };
  }, [items]);
  const [saved] = useState(() => openWorkspace(initial.scope));
  const [work, setWork] = useState(saved?.initial ?? empty);
  const [keep, setKeep] = useState(saved?.kept ?? false);
  const [storageFailed, setStorageFailed] = useState(!saved);
  const [data, setData] = useState(initial);
  // data.today is the catalogue's UTC reference. Deadlines and offers follow the estimator's calendar.
  const today = localDay();
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [proposal, setProposal] = useState<ProposedCost>();
  const [tab, setTab] = useState<"needs" | "prepare" | "drafts" | "offers">("needs");
  const [index, setIndex] = useState(work.batches.length - 1);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = 0; }, [tab, index, notice]);
  const latest = work.batches.at(-1);
  const names = work.names ?? latest?.recipients.map(r => r.supplier).join(" ; ") ?? "";
  const deadline = work.deadline ?? latest?.recipients[0].deadline ?? "";
  function change(patch: Partial<Workspace>, persist = keep) {
    const next = { ...work, ...patch };
    setWork(next);
    if (!saved) return;
    try {
      if (!saved.save(next, persist)) { setStorageFailed(true); return; }
      setKeep(persist);
      setStorageFailed(false);
    }
    catch { setStorageFailed(true); }
  }
  async function ready() {
    setPending(true);
    setNotice("");
    try {
      const current = await readSupplyConsultation(versionId);
      if (!mounted.current) return false;
      if (current.scope !== data.scope) { onClose(); return false; }
      if (saved && !saved.unchanged()) {
        setNotice("Une autre fenêtre a modifié cette préparation. Vérifiez la version enregistrée avant de continuer.");
        return false;
      }
      if (JSON.stringify(current) !== JSON.stringify(data)) {
        setData(current);
        setNotice("Les sources ont changé. Vérifiez les écarts puis confirmez à nouveau.");
        return false;
      }
      if (today !== localDay()) {
        setNotice("Le jour a changé. Vérifiez les dates de réponse et d’offre.");
        return false;
      }
      return true;
    } catch { setNotice(failure); return false; }
    finally { setPending(false); }
  }
  const needs = useMemo(() => [...consultationNeeds(data.groups, work.whole, data), ...work.manual.map(manualNeed)],
    [data, work.whole, work.manual]);
  const selected = needs.filter(n => decision(n, work.choices).selected);
  const suppliers = [...new Set(selected.flatMap(n => n.lines.flatMap(l => l.cost.supplier ?? [])))];
  const lines = needs.flatMap(need => {
    const choice = decision(need, work.choices);
    return choice.selected ? [toDraftLine(need, choice.amount)] : [];
  });
  const requiresConsent = !work.early && selected.some(provisionalDpgf);
  const recipients = names.split(/[;\n]/).map(s => s.trim()).filter(Boolean);
  const validRecipients = recipients.length > 0 && recipients.every(s => s.length <= 120) &&
    new Set(recipients.map(s => s.toLocaleLowerCase("fr"))).size === recipients.length;
  const batch = work.batches[index];
  const changes = latest ? changesSince(latest, needs) : [];
  const editable = index === work.batches.length - 1 && !changes.length && batch?.currency === data.currency;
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
    if (requiresConsent || !validated.length || validated.length !== lines.length || !validRecipients || !isValidDateOnly(deadline) ||
      deadline < today || !await ready()) return;
    const next = createBatch(validated,
      recipients, deadline, data.currency, needs, latest, work.batches);
    change({ batches: [...work.batches, next] });
    setIndex(work.batches.length);
    setTab("drafts");
  }

  return <DialogBody ref={body} className="overflow-y-auto overscroll-contain">
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant={tab === "needs" ? "primary" : "outline"} onClick={() => setTab("needs")}>Besoins ({needs.length})</Button>
      <Button type="button" variant={tab === "prepare" ? "primary" : "outline"} onClick={() => setTab("prepare")}>Préparation ({selected.length})</Button>
      <Button type="button" variant={tab === "drafts" ? "primary" : "outline"} disabled={!latest}
        onClick={() => setTab("drafts")}>Brouillons</Button>
      <Button type="button" variant={tab === "offers" ? "primary" : "outline"} disabled={!latest}
        onClick={() => setTab("offers")}>Réponses et comparaison</Button>
      <Button className="ml-auto" type="button" variant="ghost" disabled={pending}
        onClick={async () => { if (await ready()) setNotice("Sources à jour."); }}>Relire les sources</Button>
    </div>
    <label className="flex items-center gap-2 text-xs">
      <input type="checkbox" checked={keep} disabled={!saved || pending} onChange={e => change({}, e.target.checked)} />
      Conserver les brouillons et les offres sur cet appareil après fermeture de l’onglet. À réserver à un profil personnel.
    </label>
    {storageFailed && <p role="alert">Enregistrement local indisponible. Gardez cette fenêtre ouverte pour conserver la préparation.</p>}
    {notice && <p role="status">{notice}</p>}
    {!!changes.length && <div role="alert" className="space-y-1 rounded-control border border-warning p-4">
      <strong>Consultation à actualiser</strong>
      {changes.map((c, i) => <p key={i}>{c}</p>)}
      <p>Confirmez les nouvelles quantités dans les besoins. La consultation précédente reste consultable.</p>
    </div>}
    <fieldset disabled={pending} className="min-w-0 space-y-4">
      {tab === "needs" && <>
        {data.note && <p className="text-xs">{data.note}</p>}
        <SupplyNeeds needs={needs} groups={data.groups} numbers={numbers} today={data.today} currency={data.currency}
          work={work} change={change} focus={onFocus ? id => { onClose(); onFocus(id); } : undefined} />
      </>}
      {tab === "prepare" && <>
        <h3 className="font-semibold">Tous les articles sélectionnés, filtres levés</h3>
        {selected.map(n => {
          const choice = decision(n, work.choices);
          return <label key={n.key} className="flex items-center gap-2">
            <input type="checkbox" checked onChange={() => change({ choices: { ...work.choices, [n.key]: { ...choice, selected: false } } })} />
            {n.title} · {choice.amount || "À préciser"} {n.unit} · {provisionalDpgf(n) ? "DPGF provisoire" : n.measured != null ? "Métré" : n.kind === "Hors catalogue" ? "Manuel" : "Chiffrage"}
          </label>;
        })}
        {!!suppliers.length && <div>Fournisseurs des prix existants {suppliers.map(s => <Button type="button" key={s}
          variant="outline" disabled={recipients.includes(s)} onClick={() => change({ names: [...recipients, s].join(" ; ") })}>{s}</Button>)}</div>}
      </>}
      {(tab === "needs" || tab === "prepare") && <>
        {selected.some(provisionalDpgf) && <label className="flex gap-2 text-sm"><input type="checkbox" checked={!!work.early}
          onChange={e => change({ early: e.target.checked })} />Consulter avant métré sur DPGF provisoire (quantités du chiffrage à rapprocher)</label>}
        <div className="bottom-0 flex flex-wrap items-end gap-2 border-t border-border bg-surface py-2 md:sticky">
          <label className="grow text-xs">Fournisseurs séparés par un point-virgule
            <Input placeholder="Fournisseur A ; Fournisseur B" value={names} onChange={e => change({ names: e.target.value })} /></label>
          <label className="text-xs">Réponse souhaitée
            <Input type="date" min={today} value={deadline} onChange={e => change({ deadline: e.target.value })} /></label>
          <Button type="button" disabled={!lines.length || (tab === "prepare" && (requiresConsent || !validRecipients || lines.includes(null) || !isValidDateOnly(deadline) || deadline < today))}
            onClick={() => { if (tab === "needs") setTab("prepare"); else void prepare(); }}>{tab === "needs" ? "Revoir la sélection" : latest ? "Confirmer la nouvelle version" : "Valider les quantités et préparer"} ({lines.length})</Button>
          {names && !validRecipients && <p className="w-full text-xs text-danger">Indiquez des noms distincts de 120 caractères maximum.</p>}
          {lines.includes(null) && <p className="w-full text-xs text-danger">Complétez ou décochez les besoins incomplets, y compris dans les autres lots.</p>}
        </div>
      </>}
      {(tab === "drafts" || tab === "offers") && batch && <>
        <NativeSelect aria-label="Historique des consultations" value={index} onChange={e => setIndex(Number(e.target.value))}>
          {work.batches.map((b, n) => <option key={n} value={n}>Version {n + 1} · {new Date(b.created).toLocaleString("fr-FR")}</option>)}
        </NativeSelect>
        {!editable && <p>Version en lecture seule</p>}
        <SupplierDrafts offers={tab === "offers"} key={index} editable={editable} ready={ready} today={today} batch={batch} currency={batch.currency}
          update={next => change({ batches: work.batches.map((b, n) => n === index ? next : b) })}
          canApply={id => data.currency === "EUR" && targets.has(id)} onOffer={setProposal} />
      </>}
    </fieldset>
    {target && proposal && <V3SiteCostDialog item={target} open isReadOnly={!editable} proposal={proposal}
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
