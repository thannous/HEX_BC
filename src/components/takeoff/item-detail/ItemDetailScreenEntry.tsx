"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, type ComponentProps } from "react";

type Detail = typeof import("./TakeoffItemDetailScreen").TakeoffItemDetailScreen;

const DeferredDetail = dynamic(() =>
  import("./TakeoffItemDetailScreen").then(module => module.TakeoffItemDetailScreen)
);

let prepared: Detail | undefined;
let request: Promise<Detail> | undefined;

/** On navigation from the table only. Share the code, never the reader or its results. */
export function prepareItemDetailScreen() {
  return request ??= import("./TakeoffItemDetailScreen").then(module => {
    prepared = module.TakeoffItemDetailScreen;
    return prepared;
  }).catch(error => {
    request = undefined;
    throw error;
  });
}

export function TakeoffItemDetailScreen(props: ComponentProps<Detail>) {
  // A direct visit keeps Next's server rendering. From the table the code is
  // already on its way. Suspending again delays the first read of the item.
  const [opening] = useState(() => request);
  const [Screen, setScreen] = useState(() => prepared ?? (opening ? null : DeferredDetail));
  useEffect(() => {
    if (Screen || !opening) return;
    let active = true;
    const show = (next: typeof DeferredDetail) => { if (active) setScreen(() => next); };
    // Hand a failed import to the usual loader and route error boundary.
    void opening.then(show, () => show(DeferredDetail));
    return () => { active = false; };
  }, [Screen, opening]);

  return Screen ? <Screen {...props} /> : <p role="status" className="text-sm text-muted-foreground">Chargement du poste…</p>;
}
