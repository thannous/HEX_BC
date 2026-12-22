"use client";

import { ArrowLeft, ArrowUpRight, CircleAlert, CircleCheck, LoaderCircle, ScanSearch } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useId, useRef, useState } from "react";
import useSWR from "swr";
import { decideItemControlAction, prepareItemCheckAction, recheckItemAction, readItemControlAction } from "@/app/dashboard/affaires/_actions/takeoff-item-control";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { ControlAddress } from "@/lib/affaires/analysis-progress-contract";
import { notifyControlUpdated, wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { QUANTITY_ENTRY_CATEGORIES, type QuantityEntryCategory } from "@/lib/takeoff/quantity-entry";
import { validNote } from "@/lib/takeoff/rules/acceptance-note";

const PlanPreview = dynamic(() => import("@/components/takeoff/TakeoffPlanChooserPreview").then(module => module.TakeoffPlanChooserPreview), {
  loading: () => <p role="status">Chargement du plan…</p>,
});

type Props = {
  address: ControlAddress & { viewerKey: string };
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onDone: (message: string, href: string | undefined, needsReview: boolean) => void;
};
type Source = Exclude<QuantityEntryCategory, "hypothesis">;
type Read = Extract<Awaited<ReturnType<typeof readItemControlAction>>, { ok: true }>["data"];
type Offer = Extract<Awaited<ReturnType<typeof prepareItemCheckAction>>, { ok: true }>["data"];
const errorText = (error: unknown) => error instanceof TakeoffActionError ? error.message
  : "Enregistrement non confirmé. Actualisez le suivi pour vérifier la décision.";
const readErrorText = (error: unknown) => error instanceof TakeoffActionError ? error.message
  : "Lecture de la mesure impossible. Réessayez.";

export default function AnalysisItemControl(props: Props) {
  const { address, onClose } = props;
  const { data, error, mutate } = useSWR(["item-control", address.viewerKey, address.projectId, address.jobId, address.itemId, address.answerId],
    async () => unwrapTakeoffActionResult(await readItemControlAction(address)),
    { shouldRetryOnError: false, revalidateOnFocus: false, revalidateOnReconnect: false, revalidateOnMount: false,
      refreshInterval: data => data?.check?.state === "running" ? 2000 : 0 });
  // Read at each opening, never deduplicated: SWR may still hold the previous opening's measure.
  const [read, setRead] = useState(false);
  useEffect(() => { void mutate().finally(() => setRead(true)); }, [mutate]);
  // Once open, the form stays: a refresh or its failure must not drop what the member is typing.
  const [opened, setOpened] = useState(false);
  if (!opened && data && !error && (read || data.check?.state === "running")) setOpened(true);
  if (!data || !opened) return <div className="space-y-2 px-2 text-sm">
    <Button size="sm" variant="ghost" onClick={onClose}><ArrowLeft aria-hidden="true" />Retour au suivi</Button>
    {error ? <><p role="alert">{readErrorText(error)}</p>
      <Button variant="outline" size="sm" onClick={() => void mutate()}>Actualiser</Button></>
      : <p role="status">Lecture de la mesure enregistrée…</p>}
  </div>;
  return <>
    {error && <div role="alert" className="flex flex-wrap items-center gap-2 px-2 text-sm text-warning">
      {readErrorText(error)}
      <Button variant="outline" size="sm" onClick={() => void mutate()}>Actualiser</Button>
    </div>}
    <ControlForm {...props} item={data} stale={Boolean(error)} reload={() => void mutate()} key={data.updatedAt} />
  </>;
}

function ControlForm({ address, item, stale, onClose, onDone, onBusyChange, reload }: Props & { item: Read; stale: boolean; reload: () => void }) {
  // Keep the original timestamp with the displayed value, even if a background refresh arrives.
  const [original] = useState(item);
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const [quantity, setQuantity] = useState(String(original.quantity ?? "").replace(".", ","));
  const [unit, setUnit] = useState(original.unit ?? "");
  const [category, setCategory] = useState<Source | "">("");
  const [exclude, setExclude] = useState(!original.canEnter && original.canExclude);
  const [manual, setManual] = useState(original.check?.state === "matched" || (!original.canCheck && !original.check));
  const [offer, setOffer] = useState<Offer | null>(null);
  const [step, setStep] = useState<"prepare" | "checking" | null>(null);
  const check = item.check;
  const checking = step === "checking" || check?.state === "running";
  const matched = check?.state === "matched";
  const preview = manual && !exclude && !checking && original.page && original.preview
    ? { href: original.preview, firstPage: original.page } : null;
  const changed = matched && Number(quantity.replace(",", ".")) !== original.quantity;
  const checkLabel = matched ? "Contrôle concordant · à confirmer" : check?.state === "different"
    ? "Écart détecté · " + String(check.quantity).replace(".", ",") + " " + check.unit
    : check?.state === "uncertain" ? "Preuve insuffisante" : check?.state === "failed" ? "Contrôle IA interrompu"
      : "Contrôle indépendant incomplet";
  const [notes, setNotes] = useState({ exclude: "", measure: "" });
  const kind = exclude ? "exclude" : "measure";
  const note = notes[kind].trim();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const validQuantity = /^\d{1,9}([,.]\d{1,3})?$/.test(quantity.trim()) && Number(quantity.replace(",", ".")) > 0;
  const valid = exclude ? original.canExclude : original.canEnter && category && validQuantity && unit.trim();

  async function recheck() {
    if (saving.current || checking) return;
    saving.current = true;
    setError("");
    setStep(offer ? "checking" : "prepare");
    try {
      if (!offer) {
        setOffer(unwrapTakeoffActionResult(await prepareItemCheckAction(address, original.updatedAt)));
        return;
      }
      const { source, ceiling, model } = offer;
      window.setTimeout(wakeAnalysisProgress, 1000);
      unwrapTakeoffActionResult(await recheckItemAction(address, original.updatedAt, { source, ceiling, model }));
      notifyControlUpdated(address.jobId);
      reload();
    } catch (reason) {
      setOffer(null);
      setError(reason instanceof TakeoffActionError ? reason.message : "Actualisez le suivi pour vérifier le dernier contrôle.");
    } finally {
      saving.current = false;
      setStep(null);
      if (offer) wakeAnalysisProgress();
    }
  }

  async function save() {
    if (saving.current || !valid || !validNote(note) || (!exclude && !category)) return;
    saving.current = true;
    setBusy(true);
    onBusyChange(true);
    setError("");
    try {
      const result = unwrapTakeoffActionResult(await decideItemControlAction(address, original.updatedAt,
        !category || exclude ? { kind: "exclude", note }
          : address.answerId ? { kind: "measure", quantity, category, note, ...(!original.unit && { unit }) }
            : { kind: "confirm", quantity, category, note }));
      if (!address.answerId) notifyControlUpdated(address.jobId);
      onDone(original.designation + " · " + result.message,
        exclude || result.status === "validated" ? undefined : original.href, result.status === "review");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      saving.current = false;
      setBusy(false);
      onBusyChange(false);
      wakeAnalysisProgress();
    }
  }
  return <section aria-label="Reprendre cet ouvrage" data-plan-preview={preview ? "" : undefined}
    className="max-h-[80dvh] space-y-2 overflow-y-auto px-2 pb-2 text-sm wrap-anywhere">
    <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}><ArrowLeft aria-hidden="true" />Retour au suivi</Button>
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{address.name}</p>
      <h3 ref={heading} tabIndex={-1} className="text-base font-semibold">{original.designation}</h3>
      <a href={original.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary underline">
        {original.file || "Voir le plan"}{original.page && " · page " + original.page}<ArrowUpRight aria-hidden="true" className="size-4" />
      </a>
    </div>
    <div className={preview ? "grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" : "min-w-0"}>
    {preview && <div className="min-w-0 lg:sticky lg:top-0">
      <PlanPreview fixedPage {...preview} name={original.file || original.designation} />
    </div>}
    <div className="min-w-0 space-y-4">
    <div className="space-y-2 rounded-control border border-border bg-muted p-4">
      <p className="flex items-center gap-2 font-semibold">{matched && !changed
        ? <CircleCheck aria-hidden className="size-4 text-success" />
        : <CircleAlert aria-hidden className="size-4 text-warning" />}
        {address.answerId ? "Lecture du poste incomplète" : changed ? "Quantité modifiée · à justifier" : checkLabel}</p>
      {!check && <p>{original.reason}</p>}
      {original.quantity === null ? <p>Aucune quantité retenue sur ce plan. Les autres ouvrages restent inchangés.</p> :
      <p><strong>Mesure conservée · {String(original.quantity).replace(".", ",")} {original.unit}</strong>
        {original.proof && original.proof !== original.reason && <span className="block text-xs text-muted-foreground">{original.proof}</span>}</p>}
    </div>
    {checking ? <div role="status" className="space-y-1 py-2">
      <p className="flex items-center gap-2 font-semibold"><LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />Contrôle IA en cours</p>
      <p>Seul cet ouvrage est contrôlé. Vous pouvez fermer le volet et revenir ici.</p>
    </div> : !manual ? <>
      {check && <div role="status" className="space-y-1 py-1">
        {check.evidence && <p>{check.evidence}</p>}
      </div>}
      {!matched && original.canCheck && <div className="space-y-2">
        <p>Seul cet ouvrage sera contrôlé sur la page {original.page}. La mesure et les autres ouvrages restent inchangés.</p>
        {offer && <p className="font-medium">{offer.label} · {offer.model}</p>}
        <Button className="w-full" disabled={stale || !!step} onClick={() => void recheck()}>
          <ScanSearch aria-hidden />{step ? "Vérification des réglages…" : offer ? "Confirmer le contrôle IA" : "Relancer le contrôle IA"}
        </Button>
        {offer && <Button variant="ghost" className="w-full" onClick={() => setOffer(null)}>Annuler</Button>}
      </div>}
      {!offer && !step && <>
        <Button className="w-full" variant="outline" onClick={() => {
          setExclude(false);
          setManual(true);
          setError("");
        }}>Vérifier moi-même</Button>
        <Button variant="ghost" className="w-full" onClick={() => { setExclude(true); setManual(true); setError(""); }}>Écarter cet ouvrage</Button>
      </>}
      {error && <div role="alert" className="text-danger">{error}
        <Button variant="link" size="sm" onClick={reload}>Actualiser l’ouvrage</Button>
      </div>}
    </> : <fieldset disabled={busy} className="min-w-0 space-y-2">
      {!matched && (original.canCheck || check) && <Button variant="link" size="sm" onClick={() => {
        setOffer(null);
        setManual(false);
        setError("");
      }}><ArrowLeft aria-hidden />Retour aux choix</Button>}
      {!exclude && <>
        {check?.evidence && <div className="space-y-1">
          <h4 className="font-semibold">{matched && !changed ? "Calcul à vérifier" : "Dernier contrôle IA"}</h4>
          <p>{check.evidence}</p>
        </div>}
        {!address.answerId && !preview && <p className="text-muted-foreground">Aperçu du plan indisponible. Vérifiez la quantité avec votre source.</p>}
        {address.answerId && <p>Relevez la quantité sur le plan et indiquez votre source.</p>}
        <Field><FieldLabel htmlFor={id + "-quantity"}>Quantité retenue{original.unit && " (" + original.unit + ")"}</FieldLabel>
          <Input id={id + "-quantity"} inputMode="decimal" value={quantity} aria-invalid={Boolean(quantity) && !validQuantity}
            onChange={event => setQuantity(event.target.value)} />
          {quantity && !validQuantity && <p role="alert" className="text-xs text-danger">Saisissez une quantité positive avec trois décimales au maximum.</p>}
        </Field>
        {!original.unit && <Field><FieldLabel htmlFor={id + "-unit"}>Unité retenue</FieldLabel>
          <Input id={id + "-unit"} maxLength={16} value={unit} onChange={event => setUnit(event.target.value)} />
        </Field>}
        <Field><FieldLabel htmlFor={id + "-source"}>Source de la vérification</FieldLabel>
          <NativeSelect id={id + "-source"} value={category} onChange={event => setCategory(event.target.value as Source | "")}>
            <option value="">Choisir la source</option>
            {Object.entries(QUANTITY_ENTRY_CATEGORIES).filter(([key]) => key !== "hypothesis")
              .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </NativeSelect>
        </Field>
      </>}
      <Field><FieldLabel htmlFor={id + "-note"}>{exclude ? "Motif de mise à l’écart" : "Preuve ou calcul"} · 10 caractères minimum</FieldLabel>
        <Textarea id={id + "-note"} rows={3} maxLength={500} value={notes[kind]}
          placeholder={exclude ? undefined : "Indiquez les repères, les cotes ou votre comptage."}
          onChange={event => setNotes({ ...notes, [kind]: event.target.value })} />
      </Field>
      {error && <div role="alert" className="text-danger">{error}
        <Button size="sm" variant="link" onClick={reload}>Actualiser l’ouvrage</Button>
      </div>}
      <div className="bottom-0 space-y-1 bg-popover pt-2 lg:sticky">
        <p className="text-xs text-muted-foreground">Aucun appel IA ni envoi au devis.</p>
        <Button className="h-auto min-h-11 w-full whitespace-normal" disabled={stale || !valid || !validNote(note)} onClick={() => void save()}>
          {busy ? "Enregistrement…" : exclude ? "Confirmer la mise à l’écart" : address.answerId
            ? "Enregistrer cette quantité" : "Confirmer et valider cette quantité"}
        </Button>
        {original.canEnter && original.canExclude && <Button variant="ghost" className="w-full" onClick={() => { setExclude(!exclude); setError(""); }}>
          {exclude ? "Revenir à la quantité" : "Écarter cet ouvrage"}
        </Button>}
      </div>
    </fieldset>}
    </div>
    </div>
  </section>;
}
