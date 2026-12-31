"use client";

import { BookOpen, ChevronLeft, ChevronRight, Columns2, Crosshair, Eye, EyeOff, Files, GitBranch, ListChecks, Ruler, Split } from "lucide-react";
import Link from "next/link";
import { useId, type ReactNode } from "react";

import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";

import type { AtelierProof } from "../atelier-review-navigation";
import type { AtelierPanels } from "./atelier-layout";
import { AtelierSheetTabs, type AtelierSheet } from "./AtelierFrameParts";
import { systemColor, type RegisterMatch } from "./atelier-register";

import { editableLength } from "./RegisterCorrection";
import styles from "./AtelierRegister.module.css";

type Answer = NonNullable<ItemTableResponseLine["readings"][number]["answer"]>;
type Observation = Answer["observations"][number];

export type WorkshopRegister = {
  itemId: string;
  head: ReactNode;
  add?: ReactNode;
  strip: (vector: boolean) => ReactNode;
  evidence: (ids: string[], inspect?: (id: string) => void) => ReactNode;
  observations: Observation[];
  showQuantities: boolean;
  current: string | null;
  remember: (id: string) => void;
  matches: (id: string) => RegisterMatch[];
  open: (target: AtelierProof, id: string) => void;
};

export function verifyingRegister(panels: AtelierPanels, show: boolean) {
  return !panels.open.settings && !(show && panels.open.poste);
}

export function RegisterModes({ panels, show, change, measure }: {
  panels: AtelierPanels;
  show: boolean;
  change: (next: boolean) => void;
  measure: () => void;
}) {
  const measuring = panels.open.settings;
  const comparing = !measuring && show && panels.open.poste;
  return <div className={styles.actions}>
    <div className={styles.modes} role="group" aria-label="Travail sur le plan">
      <Button variant="ghost" size="sm" type="button" onClick={measure} aria-pressed={measuring}><Ruler aria-hidden />Mesurer</Button>
      <Button variant="ghost" size="sm" type="button" aria-pressed={verifyingRegister(panels, show)} onClick={() => {
        if (measuring) panels.set("settings", false);
        change(false);
        panels.set("poste", true);
      }}><ListChecks aria-hidden />Vérifier</Button>
      <Button variant="ghost" size="sm" type="button" aria-pressed={comparing} onClick={() => {
        if (measuring) panels.set("settings", false);
        change(true);
        panels.set("poste", true);
      }}><Split aria-hidden />Comparer</Button>
    </div>
    <Button variant="ghost" size="sm" type="button" className={styles.eye} aria-pressed={show} aria-label="Afficher les quantités du registre"
      title={show ? "Masquer les quantités" : "Afficher les quantités du registre"} onClick={() => change(!show)}>
      {show ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
      <span>{show ? "Quantités visibles" : "Quantités masquées"}</span>
    </Button>
  </div>;
}

export function RegisterHeading({ line, system, sheets, current, onSelect, href, allowLeave }: {
  line: ItemTableResponseLine; system: string; sheets: AtelierSheet[]; current: string; onSelect: (value: string) => void;
  href: string; allowLeave: () => boolean;
}) {
  const chapterId = useId();
  return <div className={styles.heading} data-workspace-heading="">
    <div className={styles.identity}>
      <div>
        <p><span className={styles.dot} style={{ backgroundColor: systemColor(system) }} aria-hidden />{system}
          {line.reference?.dpgfReference && <small>{line.reference.dpgfReference}</small>}
        </p>
        <h2 title={line.label}>{line.label}</h2>
      </div>
      <Button variant="ghost" size="sm" type="button" popoverTarget={chapterId} className={styles.chapters} aria-label="Chapitres">
        <GitBranch aria-hidden /><span>Chapitres</span>
      </Button>
      <div id={chapterId} popover="auto" className={styles.popover}>
        <h3>Rattachement commercial</h3>
        <p>{line.sectionPath.join(" › ") || "Aucun chapitre renseigné"}</p>
        {line.reference?.dpgfReference && <p>Référence DPGF - {line.reference.dpgfReference}</p>}
        <Button size="sm" variant="outline" popoverTarget={chapterId} popoverTargetAction="hide">Fermer</Button>
      </div>
      <Link href={href} className={styles.detail} onNavigate={event => { if (!allowLeave()) event.preventDefault(); }}>
        Fiche du poste <ChevronRight aria-hidden />
      </Link>
    </div>
    <div className={styles.views}>
      <AtelierSheetTabs sheets={sheets} value={current} onSelect={onSelect} />
      <div className={styles.all}><Files aria-hidden /><span>Toutes les vues</span>
        <NativeSelect size="sm" aria-label="Toutes les vues" value={current} onChange={event => onSelect(event.target.value)}>
          {sheets.map((sheet, i) => <option key={sheet.value} value={sheet.value}>{i + 1} - {sheet.plan} - p. {sheet.page}{sheet.kind && ` - ${sheet.kind}`}</option>)}
        </NativeSelect>
      </div>
    </div>
  </div>;
}

const roles = { contribution: "Contribution", alternative: "Variante non retenue", candidate: "Indice à vérifier" };

export function RegisterProof({ register, scale, disabled, ids, select, open, compare }: {
  register: WorkshopRegister; scale: string | null; disabled: boolean; ids: readonly string[];
  select: (id: string) => void; open: () => void; compare?: () => void;
}) {
  const index = register.current ? ids.indexOf(register.current) : -1;
  const active = index >= 0 ? register.observations.find(row => row.vectorItemId === register.current)
    : register.observations.length === 1 ? register.observations[0] : null;
  return <div className={styles.proof} data-register-proof="">
    <div className={styles.proofText}>
      <strong>{active ? roles[active.role] : "Feuille du poste"}{scale && ` - ${scale}`}</strong>
      {register.showQuantities && active?.evidence && <p title={active.evidence}>{active.evidence}</p>}
    </div>
    {ids.length > 0 && <div className={styles.stepper}>
      {ids.length > 1 && <Button variant="ghost" size="sm" type="button" aria-label="Tracé précédent" disabled={disabled}
        onClick={() => select(ids[index <= 0 ? ids.length - 1 : index - 1])}><ChevronLeft aria-hidden /></Button>}
      <Button variant="ghost" size="sm" type="button" aria-label="Cadrer le tracé" disabled={disabled} onClick={() => select(ids[Math.max(0, index)])}>
        <Crosshair aria-hidden />{index < 0 ? `${ids.length} tracé${ids.length > 1 ? "s" : ""}` : `${index + 1} / ${ids.length}`}
      </Button>
      {ids.length > 1 && <Button variant="ghost" size="sm" type="button" aria-label="Tracé suivant" disabled={disabled}
        onClick={() => select(ids[(index + 1) % ids.length])}><ChevronRight aria-hidden /></Button>}
    </div>}
    {compare && <Button variant="ghost" size="sm" type="button" aria-label="Voir les vues" title="Voir les vues" className={styles.justify} disabled={disabled} onClick={compare}>
      <Columns2 aria-hidden /><span>Voir les vues</span>
    </Button>}
    <Button variant="ghost" size="sm" type="button" aria-label="Justificatif" className={styles.justify} onClick={open}>
      <BookOpen aria-hidden /><span>Justificatif</span>
    </Button>
  </div>;
}

export function RegisterEvidence({ answer, page, show, inspect, ids, current, projectId, allowLeave, canCorrect, correctLength }: {
  correctLength?: (observation: Observation, number: number, linked: boolean) => void;
  answer: Answer; page: number; show: boolean; ids: readonly string[]; current: string | null;
  inspect?: (id: string) => void; projectId: string; allowLeave: () => boolean; canCorrect: boolean;
}) {
  return <ol className={styles.evidence} aria-label="Relevés de cette feuille">
    {answer.observations.filter(row => row.page === page).map((row, i) => {
      const id = row.vectorItemId;
      const linked = id && ids.includes(id);
      const contribution = row.role === "contribution" && row.takeoffItemId && row.row ? row.takeoffItemId : null;
      const href = contribution && takeoffReviewHref({ projectId, jobId: answer.jobId, targeted: true, line: contribution })
        + "&" + new URLSearchParams({ reponse: answer.answerId, contribution });
      return <li key={row.observationId} data-active={linked && id === current || undefined}>
        <strong>{i + 1} - {roles[row.role]}{contribution && row.row?.quantity !== row.quantity ? " corrigée" : ""}</strong>
        {row.row?.isExcluded ? " - Écartée" : row.row?.isVerified ? " - Vérifiée" : null}
        {show && <p>{formatItemQuantity(row.row?.quantity ?? row.quantity, row.row?.unit ?? row.unit)}</p>}
        {show && row.evidence && <p>{row.evidence}</p>}
        {linked ? <Button type="button" variant="outline" size="sm" disabled={!inspect} onClick={() => inspect?.(id)}>
          Voir le tracé {ids.indexOf(id) + 1}
        </Button> : <p>Localisation à la feuille - aucun tracé précis disponible.</p>}
        {canCorrect && correctLength && editableLength(row) && <Button variant="outline" type="button" size="sm"
          onClick={() => { if (allowLeave()) correctLength(row, i + 1, Boolean(linked)); }}>Corriger la longueur</Button>}
        {href && canCorrect && <Link href={href} onNavigate={event => { if (!allowLeave()) event.preventDefault(); }}>Contrôler la contribution</Link>}
      </li>;
    })}
  </ol>;
}
