"use client";

import { MousePointerClick, X } from "lucide-react";
import { useContext, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import type { WorkspaceToolButton } from "@/components/workspace";

import { TakeoffToolViewContext } from "./takeoff-tool-view";

type Mode = { isActive(): boolean; toggle(active: boolean): { accepted: boolean } };

function annotationMode() {
  const api = (document as Document & { oai?: { annotation?: Mode } }).oai?.annotation;
  return typeof api?.isActive === "function" && typeof api.toggle === "function" ? api : null;
}

/** Whether this browser lets a page register a surface for annotations. */
export function planAnnotationAvailable() {
  return typeof (document as Document & { oai?: { annotation?: { registerSurface?: unknown } } }).oai?.annotation?.registerSurface === "function";
}

export function readAnnotationMode() {
  try {
    const active = annotationMode()?.isActive();
    return typeof active === "boolean" ? active : null;
  } catch {
    return null;
  }
}

function listen(notify: () => void) {
  document.addEventListener("oaiannotationmodechange", notify);
  return () => document.removeEventListener("oaiannotationmodechange", notify);
}

const absent = () => null;
const ignore = () => () => {};

/** An annotation in ChatGPT is distinct from the measurement tools which edit the plan. */
export function PlanAnnotationButton({ owner, tool: Tool, rail }: {
  owner?: object | null;
  tool?: typeof WorkspaceToolButton;
  rail?: boolean;
}) {
  const store = useContext(TakeoffToolViewContext);
  const surface = useSyncExternalStore(store?.subscribe ?? ignore, () => store?.read().planAnnotation?.owner ?? null, absent);
  const ready = surface !== null && (owner === undefined || surface === owner);
  // In a wrapping PDF toolbar a button on the next row changes the available height.
  // Removing it during a refit would resize the sheet again and start another render indefinitely.
  const reserve = !rail && owner != null && typeof document !== "undefined" && planAnnotationAvailable();
  const observe = ready || reserve;
  const active = useSyncExternalStore(observe ? listen : ignore, observe ? readAnnotationMode : absent, absent);
  if (active === null) return null;

  function toggle() {
    if (!ready || store?.read().planAnnotation?.owner !== surface || navigator.userActivation?.isActive === false) return;
    try {
      // Only a live click may request the change. Acceptance alone does not confirm the new mode.
      const api = annotationMode();
      if (api && api.isActive() === active) api.toggle(!active);
    } catch { /* The browser may have revoked access since the button was displayed. */ }
  }

  const label = active ? "Quitter le pointage" : "Pointer dans ChatGPT";
  const hint = active ? "Maintenez Espace pour cliquer ici ou quittez depuis ChatGPT." : "Choisissez un point du plan à commenter dans ChatGPT.";
  const Icon = active ? X : MousePointerClick;
  if (Tool) return <Tool label={label} description={hint} text={rail ? undefined : label} disabled={!ready}
    shortcut={active ? "Espace + clic" : undefined} icon={<Icon aria-hidden />} onClick={toggle} />;

  return <Button type="button" size="xs" variant="ghost" aria-label={label} aria-description={hint}
    disabled={!ready} aria-hidden={!ready || undefined} style={ready ? undefined : { visibility: "hidden" }}
    title={active ? `${label} · Espace + clic` : label} onClick={toggle}>
    <Icon className="size-4" aria-hidden /><span className="hidden lg:inline">{label}</span>
  </Button>;
}
