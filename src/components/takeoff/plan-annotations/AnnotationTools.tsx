"use client";

import {
  ArrowUpRight, Check, ChevronDown, ChevronUp, Copy, Eraser, Eye, EyeOff, Highlighter, Layers,
  MessageSquareText, Minus, MousePointer2, NotebookPen, Pencil, PencilLine, Plus, Redo2, RotateCw, Square, Trash2, Type, Undo2, X,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { useHandMeasuresScope } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { Button } from "@/components/ui/button";
import { bareKeyMayDecide, useWorkspaceToolSheet, WorkspaceToolButton } from "@/components/workspace";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import { annotationColors } from "@/lib/takeoff/plan-annotations/contracts";
import { annotationLayers, annotationNames, layerOf, type AnnotationLayer, type AnnotationTool } from "@/lib/takeoff/plan-annotations/geometry";
import { cn } from "@/lib/utils";

import { colors } from "./AnnotationDrawing";
import { useAnnotations, type AnnotationState } from "./AnnotationScope";

const tools = { ink: Pencil, text: Type, highlight: Highlighter, arrow: ArrowUpRight, box: Square,
  note: MessageSquareText, select: MousePointer2, erase: Eraser };
const names = { red: "Rouge", blue: "Bleu", orange: "Orange", green: "Vert", black: "Noir" };
const hints = {
  ink: "Écrivez au stylet ou dessinez à la souris.",
  text: "Touchez le plan pour écrire. Maj + Entrée ajoute une ligne.",
  highlight: "Glissez sur le passage à surligner.",
  arrow: "Glissez vers le point à désigner.",
  box: "Glissez d’un coin à l’autre de la zone.",
  note: "Touchez le plan pour épingler une note.",
  select: "Touchez une annotation ou faites-la glisser.",
  erase: "Passez sur les annotations à effacer.",
};

function Action({ label, onClick, pressed, disabled, children }: {
  label: string; onClick: () => void; pressed?: boolean; disabled?: boolean; children: ReactNode;
}) {
  return <Button type="button" size="icon-sm" variant={pressed ? "primary" : "ghost"} title={label}
    aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className="pointer-coarse:size-11">
    {children}
  </Button>;
}

export function AnnotationButton({ rail, otherTool, leave, unavailable, inform }: {
  rail: boolean; otherTool: boolean; leave: () => void; unavailable?: string; inform?: (reason: string) => void;
}) {
  const model = useAnnotations();
  const anchor = useRef<HTMLSpanElement>(null);
  const close = useEffectEvent(() => model?.close());
  useEffect(() => { if (otherTool) close(); }, [otherTool]);
  const toggle = () => {
    if (!model?.editor) return;
    if (model.open) model.close();
    else {
      leave();
      model.setOpen(true);
    }
  };
  const key = useEffectEvent((event: KeyboardEvent) => {
    const root = anchor.current?.closest("[data-workspace]") ?? null;
    if (!model?.editor || !root || event.defaultPrevented || event.isComposing || event.altKey || isItemDetailFieldTarget(event.target)) return;
    const letter = event.key.toLowerCase();
    if (model.active && (event.ctrlKey || event.metaKey)) {
      if (!(event.target instanceof Node && (root.contains(event.target) || event.target === document.body))) return;
      if (letter !== "z" && letter !== "y") return;
      event.preventDefault();
      if (event.shiftKey || letter === "y") model.editor.redo();
      else model.editor.undo();
      return;
    }
    if (event.repeat || event.shiftKey || !bareKeyMayDecide(event, root)) return;
    if (letter === "b") toggle();
    else if (model.open && event.key === "Escape") model.close();
    else if (model.active && model.selected && (event.key === "Delete" || event.key === "Backspace")) {
      model.remove(new Set([model.selected.id]));
    } else return;
    event.preventDefault();
  });
  useEffect(() => {
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  if (!model) return null;
  const reason = unavailable || "Ouvrez une copie confirmée du plan.";
  return <>
    <span ref={anchor} hidden data-annotation-tool="" />
    <WorkspaceToolButton icon={<NotebookPen />} text={rail ? undefined : "Annoter"} label={model.editor ? "Annoter" : "Annoter · " + reason}
      pressed={model.open} shortcut={model.editor ? "b" : undefined} disabled={!model.editor} onClick={toggle}
      onDisabledPress={() => inform?.(reason)} description="Vos annotations personnelles, sans effet sur les quantités." />
  </>;
}

export function AnnotationLayers() {
  const model = useAnnotations();
  if (!model?.state?.marks.length) return null;
  return <div role="group" aria-label="Calques personnels" className="flex flex-col border-t border-border pt-1 text-xs">
    <div className="flex items-center justify-between gap-1">
      <strong>Mes annotations</strong>
      <Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={model.toggleAll}>
        {model.marks.length ? <><EyeOff />Tout masquer</> : <><Eye />Tout afficher</>}
      </Button>
    </div>
    {(Object.keys(annotationLayers) as AnnotationLayer[]).map(layer => {
      const count = model.state!.marks.filter(mark => layerOf(mark.kind) === layer).length;
      return count ? <Button key={layer} variant="ghost" size="xs" className="justify-start pointer-coarse:h-11"
        aria-pressed={model.layers[layer]} onClick={() => model.toggleLayer(layer)}>
        {model.layers[layer] ? <Eye /> : <EyeOff />}{annotationLayers[layer]} ({count})
      </Button> : null;
    })}
  </div>;
}

function Formatting({ model, sheetWidth }: { model: AnnotationState; sheetWidth: number }) {
  const { selected, tool, put } = model;
  const writing = selected?.kind === "text" || tool === "text";
  const background = selected?.kind === "text" ? selected.background : model.background;
  if (!selected && (tool === "select" || tool === "erase")) return null;
  return <>
    <div className="flex flex-wrap items-center justify-center">
      {annotationColors.map(color => {
        const picked = color === (selected?.color ?? model.color);
        return <Button size="icon-xs" variant="ghost" key={color} title={names[color]} aria-label={names[color]} aria-pressed={picked}
          className="pointer-coarse:size-11" onClick={() => selected ? put({ ...selected, color }) : model.setColor(color)}>
          <span className="flex size-5 items-center justify-center rounded-full text-on-dark" style={{ backgroundColor: colors[color] }}>
            {picked && <Check className="size-3.5" />}
          </span>
        </Button>;
      })}
      <span className="mx-1 h-5 border-l border-border" />
      {selected ? <>
        <Action label="Réduire" onClick={() => model.resize(0.8)}><Minus /></Action>
        <Action label="Agrandir" onClick={() => model.resize(1.25)}><Plus /></Action>
      </> : ["Petit", "Moyen", "Grand"].map((label, index) =>
        <Action key={index} label={label} pressed={model.weight === index} onClick={() => model.setWeight(index)}>
          {writing ? <span style={{ fontSize: 12 + index * 3 }}>A</span> :
            <span className="rounded-full bg-current" style={{ width: 4 + index * 4, height: 4 + index * 4 }} />}
        </Action>)}
      {writing && <Action label="Fond blanc" pressed={background}
        onClick={() => selected?.kind === "text" ? put({ ...selected, background: !background }) : model.setBackground(!background)}>
        <span className="rounded-tag border border-border bg-paper px-1 text-xs text-foreground">A</span>
      </Action>}
    </div>
    {selected && <div className="flex flex-wrap items-center justify-center gap-1 border-t border-border pt-1">
      {"text" in selected && <Button size="xs" variant="outline" className="pointer-coarse:h-11" onClick={() => model.setDraft(selected)}>
        <PencilLine />Modifier
      </Button>}
      {selected.kind === "text" && <Action label="Pivoter de 15°" onClick={() => put({ ...selected, angle: (selected.angle + 15) % 360 })}>
        <RotateCw />
      </Action>}
      <Action label="Dupliquer" onClick={() => model.duplicate(sheetWidth)}><Copy /></Action>
      <Action label="Supprimer l’annotation" onClick={() => model.remove(new Set([selected.id]))}><Trash2 /></Action>
    </div>}
  </>;
}

export function AnnotationPalette({ sheetWidth }: { sheetWidth: number }) {
  const model = useAnnotations();
  const hand = useHandMeasuresScope();
  const [folded, fold] = useState(false);
  const [layers, setLayers] = useState(false);
  // On tablets the tools take the place of the open sheet. The workspace returns it on close.
  useWorkspaceToolSheet(Boolean(model?.open), () => model?.close());
  if (!model?.state || !model.editor) return null;
  const { editor, state, selected, active, open, tool } = model;
  const failed = state.status === "conflict" || state.status === "unsaved";
  if (!open && !failed && !model.backgroundIssues.length && state.status !== "saving") return null;
  const count = state.marks.length;
  return <div role="group" aria-label="Annotations personnelles" data-testid="annotations-palette"
    className={cn("flex max-h-[55dvh] flex-col gap-1 overflow-y-auto overscroll-contain rounded-control border border-border bg-surface p-2 text-xs shadow-md",
      open && !folded ? "w-80 pointer-coarse:w-96" : "w-fit max-w-80")}>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <span className="pl-1 font-semibold">{open && folded ? annotationNames[tool] : "Mes annotations"} · {count}</span>
      <span role="status" className="text-muted-foreground" data-testid="annotations-etat">
        {state.status === "loading" ? "Chargement…" : state.status === "saving" ? "Enregistrement…"
          : state.status === "ready" ? !model.editable ? "Lecture seule" : count || state.canRedo ? "Enregistré" : "Personnel" : ""}
      </span>
      {open && <div className="flex">
        <Action label={folded ? "Développer les outils" : "Réduire les outils"} onClick={() => fold(!folded)}>
          {folded ? <ChevronUp /> : <ChevronDown />}
        </Action>
        <Action label="Fermer les annotations" onClick={model.close}><X /></Action>
      </div>}
    </div>
    {model.backgroundIssues.length > 0 && <span role="alert" className="text-danger">
      Reprenez les annotations non enregistrées sur les pages {model.backgroundIssues.join(", ")}.
    </span>}
    {state.message && <div role="alert" className="flex flex-wrap items-center gap-1 px-1 text-danger">
      <span>{state.message}</span>
      {(failed || state.status === "unavailable") && <Button size="xs" variant="outline" onClick={() => void editor.retry()}>
        {state.status === "conflict" ? "Conserver les deux" : "Réessayer"}
      </Button>}
      {failed && <Button size="xs" variant="outline" onClick={() => {
        if (window.confirm("Abandonner les modifications non enregistrées et recharger le calque ?")) editor.discard();
      }}>Recharger</Button>}
    </div>}
    {open && hand?.pausedTrace && !model.draft &&
      <Button size="xs" variant="outline" className="pointer-coarse:h-11"
        onClick={() => hand.setTool(hand.pausedTrace)}>Reprendre le tracé</Button>}
    {open && active && selected?.kind === "note" &&
      <p className="max-h-24 shrink-0 overflow-auto rounded-tag bg-muted p-2 whitespace-pre-wrap wrap-anywhere">{selected.text}</p>}
    {open && !folded && <>
      {active && <>
        <div className="flex flex-wrap justify-evenly border-y border-border py-1">
          {(Object.keys(tools) as AnnotationTool[]).map(kind => {
            const Icon = tools[kind];
            return <Action key={kind} label={annotationNames[kind]} pressed={kind === tool} onClick={() => model.choose(kind)}><Icon /></Action>;
          })}
        </div>
        <Formatting model={model} sheetWidth={sheetWidth} />
        <div className="flex items-center gap-1">
          <span className="min-w-0 flex-1 pl-1 text-muted-foreground">
            {selected ? annotationNames[selected.kind] + " · " + new Date(selected.created).toLocaleDateString("fr-FR") : hints[tool]}
          </span>
          <Action label="Annuler l’annotation" disabled={!state.canUndo} onClick={editor.undo}><Undo2 /></Action>
          <Action label="Rétablir l’annotation" disabled={!state.canRedo} onClick={editor.redo}><Redo2 /></Action>
          <Action label="Calques personnels" disabled={!count} pressed={layers} onClick={() => setLayers(!layers)}><Layers /></Action>
        </div>
      </>}
      {(layers || !active) && <AnnotationLayers />}
      {!active && model.marks.map(mark => mark.kind === "note" && <p key={mark.id} className="p-1 whitespace-pre-wrap wrap-anywhere">{mark.text}</p>)}
      {model.marks.length < count && !layers && active && <Button size="xs" variant="ghost" onClick={model.showAll}>
        <Eye />Afficher les {count} annotations
      </Button>}
    </>}
  </div>;
}
