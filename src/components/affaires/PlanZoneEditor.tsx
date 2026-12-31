import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createPortal } from "react-dom";
import { Eye, EyeOff, Plus, Ruler, Trash2 } from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { savePlanZones } from "@/app/dashboard/affaires/_actions/plan-zones";
import { MAX_SHEET_ZONES, preparationSheetSchema, scaleSummary, zoneCheck, zoneSheetSchema, type SheetZone, type ZoneSheet } from "@/lib/takeoff/sheet-zones";
import { drawingPurpose, type DrawingView } from "@/lib/takeoff/drawing-view";
import { planFingerprint, readSheetZones } from "@/lib/takeoff/read-sheet-zones";
import type { Point } from "@/lib/takeoff/vectors/geometry";
import { PlanZoneFrames } from "./PlanZoneFrames";
import "./PlanZoneEditor.css";

export type PlanScaleControls = {
  editable: boolean;
  onSummary: (text: string) => void;
  drafts: Map<string, SheetZone[]>;
};
export type PlanScaleSource = PlanScaleControls & {
  /** Preparation can keep a layout or calibrated frames without updating the dossier. */
  onRetain?: (sha256: string, sheet: ZoneSheet) => string | void;
  projectId: string; documentId: string; name: string; updatedAt?: string | null; view?: DrawingView;
};
export type ZonePresentation = { active: number; hidden: boolean; pointing: Point[] | null };

const plural = (count: number) => count + (count > 1 ? " zones" : " zone");
const rounded = (n: number) => Number(n.toFixed(3));

export default function PlanZoneEditor({ source, canvas, pdf, page, initialPresentation, onPresentation, onSaving, onDirty }: {
  source: PlanScaleSource; canvas: RefObject<HTMLCanvasElement | null>; pdf: PDFDocumentProxy; page: PDFPageProxy;
  initialPresentation?: ZonePresentation;
  onPresentation?: (state: ZonePresentation) => void;
  onDirty?: (dirty: boolean) => void;
  onSaving?: (saving: boolean) => void;
}) {
  const { projectId, documentId, view, drafts, updatedAt, onSummary } = source;
  const saved = view?.scaleSheets;
  const { width, height } = page.getViewport({ scale: 1 });
  const number = page.pageNumber;
  const kind = drawingPurpose({ document_name: source.name, drawing_view: view }, number);
  const controlOnly = kind === "synoptique" || kind === "coupe" || kind === "detail";
  const [key, setKey] = useState("");
  const stored = saved?.sheets.find(row => row.page === number);
  const [zones, setZones] = useState<SheetZone[] | null>(null);
  const [hidden, setHidden] = useState(initialPresentation?.hidden ?? false);
  const [activeIndex, setActive] = useState(initialPresentation?.active ?? -1);
  const [pendingPointing, setPointing] = useState<Point[] | null>(initialPresentation?.pointing ?? null);
  const active = zones?.[activeIndex] ? activeIndex : -1;
  const pointing = active >= 0 ? pendingPointing : null;
  const loaded = zones !== null;
  useLayoutEffect(() => {
    if (loaded) onPresentation?.({ active, hidden, pointing });
  }, [active, hidden, pointing, loaded, onPresentation]);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmExclusion, setConfirmExclusion] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [initial, setInitial] = useState<SheetZone[]>([]);
  const started = useRef(false);
  const [retained, setRetained] = useState(false);
  const [separate, setSeparate] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const editable = Boolean(source.editable && (updatedAt || source.onRetain) && !saving && key);
  const zone = zones?.[active];
  const check = zone && zoneCheck(zone);
  useEffect(() => {
    const element = canvas.current;
    if (!element || started.current) return;
    setHost(element.parentElement);
    const controller = new AbortController();
    const { signal } = controller;
    async function read(element: HTMLCanvasElement) {
      const hash = await planFingerprint(pdf);
      signal.throwIfAborted();
      const different = Boolean(saved && hash !== saved.sha256);
      const initialSheet = different ? undefined : stored;
      const draftKey = JSON.stringify([documentId, hash, number, initialSheet?.zones]);
      setKey(draftKey);
      setStale(different);
      const items = initialSheet?.zones ?? await readSheetZones(page, element, signal).catch(() => {
        if (!signal.aborted) setError("Lecture automatique indisponible. Vous pouvez ajouter un cadre.");
        return [];
      });
      if (!signal.aborted) {
        started.current = true;
        setInitial(items);
        setZones(drafts.get(draftKey) ?? items);
      }
    }
    void read(element).catch(() => {
      if (!signal.aborted) {
        setError("Impossible de vérifier le PDF. Rouvrez ce document.");
        setZones([]);
      }
    });
    return () => controller.abort();
  }, [canvas, page, pdf, saved, stored, drafts, documentId, number]);
  const badge = zones && (zones.length ? scaleSummary(zones) : "Échelle non repérée");
  const summary = zones?.length ? badge + " - " + plural(zones.length) : badge;
  useEffect(() => {
    if (badge) onSummary((pdf.numPages > 1 ? "p. " + number + " - " : "") + badge);
  }, [badge, pdf.numPages, number, onSummary]);
  const dirty = drafts.has(key);
  useEffect(() => { onDirty?.(dirty || !!pointing || saving); }, [onDirty, dirty, pointing, saving]);
  if (!zones) return <div className="plan-zone-tools" role="status">Repérage des échelles…</div>;
  // Never reinterpret a previous measurement or an explicit exclusion as a proposal.
  const canCombine = !!source.onRetain && !controlOnly && (!stored || stored.reading === "combined");
  const combined = canCombine && !separate && !zones.some(item => item.reference || item.include);
  const included = zones.filter(item => item.include).length;
  const excludesSheet = !combined && !controlOnly && zones.length > 0 && !included;
  const askInclusion = editable && excludesSheet && !pointing && !confirmExclusion && !zone;
  const status = dirty ? "Modifications à enregistrer" : separate ? "Mesure par cadre" : combined && stored ? "Repérage validé"
    : (stored && !stale) || retained ? "Cadres enregistrés" : zones.length ? "Cadres proposés" : "";
  const canSave = combined ? zones.length > 0 && (!stored || dirty) : dirty || (!retained && (stale || (!stored && !!zones.length)));
  const sheet = { width, height, page: number, zones };
  const result = combined ? preparationSheetSchema.safeParse({ ...sheet, reading: "combined" }) : zoneSheetSchema.safeParse(sheet);
  const issue = !result.success && (zones.some(item => !(combined && item.ratio === 0) && (item.ratio > 10000 || item.ratio < 1))
    ? "Indiquez une échelle entre 1:1 et 1:10 000 pour chaque zone."
    : zones.some(item => item.reference && !item.reference.metres) ? "Saisissez la longueur réelle de la cote."
      : result.error.issues[0].code === "custom" ? result.error.issues[0].message : "Vérifiez les dimensions et les cotes des cadres.");

  function select(index: number) {
    setConfirmExclusion(false);
    setActive(index);
    setPointing(null);
    setError("");
    setHidden(false);
  }
  function change(next: SheetZone[]) {
    setConfirmExclusion(false);
    setError("");
    drafts.set(key, next);
    setZones(next);
  }
  function patch(changes: Partial<SheetZone>) {
    if (zones) change(zones.map((item, i) => i === active ? { ...item, ...changes } : item));
  }
  function cancel() {
    drafts.delete(key);
    setAttempted(false);
    setSeparate(false);
    setZones(initial);
    select(-1);
  }
  async function save(exclusionAccepted = false) {
    if (!editable || !zones || pointing) return;
    if (source.onRetain && !combined && !included) {
      setError("Vérifiez la cote et cochez au moins une vue à mesurer.");
      return;
    }
    setAttempted(true);
    if (!result.success) return;
    if (excludesSheet && !exclusionAccepted) {
      setConfirmExclusion(true);
      return;
    }
    setSaving(true);
    onSaving?.(true);
    setError("");
    const submittedDraft = drafts.get(key);
    try {
      const sha256 = await planFingerprint(pdf);
      if (source.onRetain) {
        const issue = source.onRetain(sha256, result.data);
        if (issue) setError(issue);
        else drafts.delete(key);
        return;
      }
      if (!updatedAt) return;
      const response = await savePlanZones({ projectId, documentId, updatedAt, sha256, sheet: result.data });
      if ("error" in response) { setError(response.error); return; }
      if (drafts.get(key) === submittedDraft) drafts.delete(key);
      setInitial(zones);
      setAttempted(false);
      setRetained(true);
      select(-1);
    } catch { setError("Impossible d'enregistrer les cadres. Vérifiez la connexion et réessayez."); }
    finally { setSaving(false); onSaving?.(false); }
  }
  return <section className="plan-zone-tools" aria-label="Échelles par zone" data-preparation={!!source.onRetain}>
    <div>
      <Ruler size={15} aria-hidden="true" />
      <strong>{summary}</strong>
      {!!zones.length && !controlOnly && !combined && !askInclusion && <span>{included} incluse{included > 1 ? "s" : ""} au métré</span>}
      <span role="status">{status}</span>
      {zones.length > 0 && <Button variant="ghost" size="xs" type="button" className="document-desk-icon" aria-label={hidden ? "Afficher les cadres" : "Masquer les cadres"}
        onClick={() => { select(-1); setHidden(!hidden); }}>{hidden ? <Eye size={16}/> : <EyeOff size={16}/>}</Button>}
      {editable && <>
        {!!zones.length && !zone && !askInclusion && <Button variant="ghost" size="xs" type="button" onClick={() => select(0)}>Ajuster</Button>}
        {zones.length < MAX_SHEET_ZONES && <Button variant="ghost" size="xs" type="button" disabled={!!pointing} onClick={() => {
          change([...zones, { bounds: { x0: width * .35, y0: height * .35, x1: width * .65, y1: height * .65 }, ratio: 0, include: false }]);
          select(zones.length);
        }}><Plus size={14}/> Ajouter une zone</Button>}
        {combined && !!zones.length && <Button variant="ghost" size="xs" type="button"
          onClick={() => { setSeparate(true); select(active < 0 ? 0 : active); }}>Mesurer par cadre</Button>}
        {!confirmExclusion && canSave &&
          <Button variant="outline" size="xs" className="plan-zone-save" disabled={!!pointing}
            type="button" onClick={() => void save()}>{combined ? "Valider le repérage" : source.onRetain ? "Retenir les vues" : "Enregistrer les cadres"}</Button>}
        {(dirty || separate) && <Button variant="ghost" size="xs" type="button" onClick={cancel}>Annuler</Button>}
      </>}
      {saving && <span>Enregistrement…</span>}
    </div>
    {combined && (!stored || dirty) && <p>{zones.length
      ? "Cadres corrects ? Validez-les, sans pointer de cote. « Mesurer par cadre » sert aux vues indépendantes."
      : "Ajoutez un cadre autour des vues à repérer. Vous pouvez laisser l'échelle vide."}</p>}
    {separate && <p>Seuls les cadres cochés seront mesurés. Vérifiez leur échelle sur une cote ou annulez pour lire les vues ensemble.</p>}
    {!source.onRetain && stale && !retained && <p role="alert">Le PDF a changé. Enregistrer ces cadres remplacera les anciens sur toutes les pages. Vérifiez à nouveau le métré.</p>}
    {editable && excludesSheet && !pointing && (confirmExclusion ?
      <div role="group" aria-label="Confirmer l'exclusion de la feuille">
        <strong>Aucune zone cochée. Exclure la page {number} du métré automatique ?</strong>
        <Button type="button" size="xs" variant="outline" onClick={() => select(active < 0 ? 0 : active)}>Revoir les zones</Button>
        <Button type="button" size="xs" variant="ghost" onClick={() => void save(true)}>Enregistrer et exclure la feuille</Button>
      </div> : askInclusion &&
      <div>
        <span>{(stored && !stale || retained) && !dirty ? "Feuille hors métré automatique." : "Pour inclure une zone, vérifiez une cote puis cochez son inclusion."}</span>
        <Button variant="link" size="xs" type="button" onClick={() => select(0)}>Contrôler la zone 1</Button>
      </div>)}
    {!source.onRetain && dirty && !zones.length && <p>Enregistrer sans cadre rétablit la lecture habituelle de la feuille.</p>}
    {zone && <>
      <div>
        <strong>Zone {active + 1}</strong>
        <label>Échelle 1:<Input size="sm" aria-label="Dénominateur de l'échelle" type="number" step="any" min={1} max={10000}
          value={zone.ratio || ""} disabled={!editable || !!pointing} onChange={event => patch({ ratio: Number(event.target.value), include: false })}/></label>
        {editable && !combined && <Button variant="ghost" size="xs" type="button" onClick={() => { setError(""); setPointing(pointing ? null : []); }}>
          {pointing ? "Annuler le pointage" : "Pointer une cote"}</Button>}
        {!pointing && zone.reference && <label>Cote réelle <Input size="sm" aria-label="Cote réelle en mètres" type="number" min={0} step="any"
          value={zone.reference.metres || ""} disabled={!editable} onChange={event => patch({
            reference: { ...zone.reference!, metres: Number(event.target.value) }, include: false,
          })}/> m</label>}
        {editable && !pointing && <Button variant="ghost" size="xs" type="button" aria-label="Supprimer la zone" onClick={() => {
          change(zones.filter((_, i) => i !== active)); select(-1);
        }}><Trash2 size={15}/></Button>}
        <Button variant="ghost" size="xs" type="button" onClick={() => select(-1)}>Fermer</Button>
      </div>
      {combined ? <p>Déplacez le cadre ou tirez ses coins. L&apos;échelle est indicative et peut rester vide.</p>
        : pointing ? <p>Dans le cadre {active + 1}, pointez {pointing.length ? "la seconde" : "la première"} extrémité de la cote.</p> :
        <div>
          {check && zone.reference?.metres ? <>
            <span>Mesure {rounded(check.measured)} m - {check.consistent ? "Échelle contrôlée" : "Écart de " + rounded(check.deviation * 100) + " %"}</span>
            {!check.consistent && editable && <Button variant="ghost" size="xs" type="button" onClick={() => patch({ ratio: rounded(check.corrected), include: false })}>
              Corriger à 1:{rounded(check.corrected)}</Button>}
          </> : editable && <span>Déplacez le cadre ou tirez ses coins. Contrôlez une cote pour le métré.</span>}
          {controlOnly ? <span>Vue de contrôle, exclue du métré.</span> : <label><input type="checkbox" checked={zone.include} disabled={!editable || !check?.consistent}
            onChange={event => patch({ include: event.target.checked })}/> Inclure au métré automatique</label>}
        </div>}
    </>}
    {error || (attempted && issue) ? <p role="alert">{error || issue}</p> : null}
    {!hidden && host && createPortal(<PlanZoneFrames zones={zones} width={width} height={height} active={active} editable={editable}
      select={select} update={(i, bounds) => change(zones.map((item, j) => i === j
        ? { ...item, bounds, reference: undefined, include: false } : item))}
      pointing={pointing} onPoint={p => {
        if (!p || !pointing) { setError("Les deux points doivent rester dans la zone sélectionnée."); return; }
        setError("");
        if (!pointing.length) { setPointing([p]); return; }
        patch({ reference: { from: pointing[0], to: p, metres: 0 }, include: false });
        setPointing(null);
      }} />, host)}
  </section>;
}
