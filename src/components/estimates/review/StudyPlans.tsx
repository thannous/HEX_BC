"use client";

import { useMemo, useRef, useState, type RefObject } from "react";
import { z } from "zod";
import { comparisonPdf } from "@/components/affaires/comparison-pdf";
import { PlanPdfSingle } from "@/components/affaires/PlanRevisionComparison";
import type { PlanFrame } from "@/components/plan-traces/PlanNavigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { StudyPlan, StudyRow } from "@/lib/estimates/review/study";
import { readNote, saveNote } from "./study-notes";

const frame = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), zoom: z.number().min(0.5).max(8) });
const side = z.object({ id: z.string(), hash: z.string(), page: z.int().positive(), view: frame.optional(),
  label: z.string().max(120), kind: z.enum(["Repère", "DN", "Ø extérieur", "Axe", "Arase", "Nombre", "Limite"]) });
const record = z.object({ a: side, b: side, note: z.string().max(600), date: z.iso.datetime(),
  verdict: z.enum(["À vérifier", "Concordant", "Écart confirmé", "Hors périmètre"]) });
type Side = z.infer<typeof side>;
type Capture = RefObject<(() => PlanFrame | null) | null>;
function initial(plan: StudyPlan, page?: number): Side {
  return { id: plan.id, hash: plan.hash, page: page ?? plan.pages[0] ?? 1, label: "", kind: "Repère" };
}
function validPlan(plans: StudyPlan[], saved: Side) {
  return plans.find(p => p.id === saved.id && p.hash === saved.hash && (!p.count || saved.page <= p.count) &&
    (!p.pages.length || p.pages.includes(saved.page)));
}
function Viewer({ name, plans, value, change, capture }: {
  name: string; plans: StudyPlan[]; value: Side; change(s: Side): void; capture: Capture;
}) {
  const plan = plans.find(p => p.id === value.id)!;
  const pdf = useMemo(() => ({ ...comparisonPdf(plan), label: name + " · " + plan.name }), [plan, name]);
  return <div className="grid min-w-0 content-start gap-2 rounded-card border border-border p-2">
    <label className="grid gap-1 font-semibold">{name}
      <NativeSelect value={value.id} onChange={e => change(initial(plans.find(p => p.id === e.target.value)!))}>
        {plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </NativeSelect>
    </label>
    <div className="flex gap-2">
      <NativeSelect aria-label={"Type de cote · " + name} value={value.kind} wrapperClassName="max-w-36"
        onChange={e => change({ ...value, kind: side.shape.kind.parse(e.target.value) })}>
        {side.shape.kind.options.map(k => <option key={k}>{k}</option>)}
      </NativeSelect>
      <Input maxLength={120} aria-label={"Repère ou valeur · " + name} placeholder="Repère ou valeur avec unité"
        value={value.label} onChange={e => change({ ...value, label: e.target.value })} />
    </div>
    {!validPlan(plans, value) && <p className="text-warning">Page hors sélection confirmée du métré.</p>}
    <PlanPdfSingle key={plan.id + "/" + value.page} pdf={pdf} page={value.page} framing={{ capture, view: value.view }}
      onPage={page => change({ ...value, page, view: undefined, label: "" })} />
  </div>;
}

function Comparison({ plans, storageKey }: { plans: StudyPlan[]; storageKey: string }) {
  const [saved, setSaved] = useState(() => readNote(storageKey, record));
  const valid = saved && validPlan(plans, saved.a) && validPlan(plans, saved.b) ? saved : undefined;
  const [a, setA] = useState(() => valid?.a ?? initial(plans[0]));
  const [b, setB] = useState(() => valid?.b ?? initial(plans[1] ?? plans[0], plans[1] ? undefined : plans[0].pages[1]));
  const [note, setNote] = useState(valid?.note ?? "");
  const [verdict, setVerdict] = useState<z.infer<typeof record>["verdict"]>(valid?.verdict ?? "À vérifier");
  const [message, setMessage] = useState("");
  const first = useRef<(() => PlanFrame | null) | null>(null), second = useRef<(() => PlanFrame | null) | null>(null);
  function change(set: (side: Side) => void, side: Side) {
    set(side);
    setMessage("");
    setVerdict("À vérifier");
  }
  function save() {
    const left = first.current?.(), right = second.current?.();
    if (!left || !right || !validPlan(plans, a) || !validPlan(plans, b)) {
      setMessage("Attendez l’affichage de deux pages du périmètre confirmé.");
      return;
    }
    if (verdict !== "À vérifier" && (!note.trim() || !a.label.trim() || !b.label.trim())) {
      setMessage("Renseignez les deux repères et le motif de la décision.");
      return;
    }
    const next = { a: { ...a, view: left }, b: { ...b, view: right }, note, date: new Date().toISOString(), verdict };
    if (!saveNote(storageKey, next)) { setMessage("Stockage local indisponible. Cadrages non enregistrés."); return; }
    setSaved(next);
    setMessage("Cadrages et note enregistrés sur cet appareil.");
  }
  return <div className="grid gap-2">
    {saved && !valid && <p className="text-warning">Une pièce a changé. Le rapprochement est à refaire.</p>}
    <div className="grid gap-2 lg:grid-cols-2">
      <Viewer name="A · Source principale" plans={plans} value={a} change={s => change(setA, s)} capture={first} />
      <Viewer name="B · Recoupement" plans={plans} value={b} change={s => change(setB, s)} capture={second} />
    </div>
    {a.kind !== b.kind ? <p className="text-warning">Grandeurs différentes. Vérifiez le référentiel et le tronçon avant de conclure.</p>
      : a.label && b.label && a.label.trim() !== b.label.trim() &&
        <p className="text-warning">Repères ou valeurs différents. Confirmez que les deux vues portent sur le même objet et la même unité.</p>}
    <div className="flex flex-wrap items-end gap-2">
      <label>Conclusion<NativeSelect value={verdict} onChange={e => { setVerdict(record.shape.verdict.parse(e.target.value)); setMessage(""); }}>
        {record.shape.verdict.options.map(t => <option key={t}>{t}</option>)}
      </NativeSelect></label>
      <label className="min-w-0 grow">Motif ou point à reprendre
        <Input maxLength={600} value={note} onChange={e => { setNote(e.target.value); setMessage(""); }} />
      </label>
      <Button type="button" onClick={save}>Mémoriser les deux vues</Button>
    </div>
    <p role="status" className="text-xs text-muted-foreground">{message || (valid && "Dernière note sur cet appareil · " + new Date(valid.date).toLocaleString("fr-FR"))}</p>
  </div>;
}

export default function StudyPlans({ plans, rows, lineId, choose, scope }: {
  plans: StudyPlan[]; rows: StudyRow[]; lineId: string; choose(id: string): void; scope: string;
}) {
  if (!plans.length) return <p>Aucun plan confirmé à jour. Vérifiez la préparation du métré et les indices des plans.</p>;
  const target = rows.find(r => r.id === lineId);
  const storageKey = scope + "/pair/" + (target?.technicalKey ?? "dossier");
  return <section className="grid gap-2">
    <label className="grid gap-1 font-medium">Poste à recouper
      <NativeSelect value={target?.id ?? ""} onChange={e => choose(e.target.value)}>
        <option value="">Ensemble du dossier</option>
        {rows.map(r => <option key={r.id} value={r.id}>{r.path} · {r.title}</option>)}
      </NativeSelect>
    </label>
    <p className="text-xs text-muted-foreground">Deux lectures indépendantes. Le zoom ne mesure aucune longueur. Le recoupement ne crée aucune quantité.</p>
    <Comparison key={storageKey} plans={plans} storageKey={storageKey} />
  </section>;
}
