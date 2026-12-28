"use client";

import type { RefObject } from "react";
import type { PlanBox } from "@/lib/takeoff/plan-bring";
import type { WorkshopRegister } from "./AtelierRegister";
import { ComparisonDialog } from "./ComparisonDialog";

/** Observations may share a geometry. They do not form new objects to count. */
export function RegisterComparison({ label, sheet, page, register, ids, drawn, current, close }: {
  label: string; sheet: RefObject<HTMLCanvasElement | null>; page: number;
  register: WorkshopRegister; ids: string[]; drawn: Map<string, PlanBox>; current: string; close: () => void;
}) {
  const traces = ids.flatMap((id, i) => {
    const box = drawn.get(id);
    const rows = register.observations.filter(row => row.vectorItemId === id && row.page === page);
    if (!box || !rows.length) return [];
    const role = rows.some(row => row.role === "contribution" && !row.row?.isExcluded) ? "Contribution"
      : rows.some(row => row.role === "contribution") ? "Contribution écartée"
      : rows.some(row => row.role === "candidate") ? "Indice à vérifier" : "Variante non retenue";
    return [{ id, box, label: `Tracé ${i + 1}`, role }];
  });
  const first = traces.find(trace => trace.id === current);
  if (!first) return null;
  return <ComparisonDialog label={label} page={page} sheet={sheet} first={first} others={traces.filter(trace => trace !== first)}
    close={close} result={id => id ? { title: "Comparaison visuelle", text: "Ces tracés du poste ne sont pas reliés. Aucune mesure n’est modifiée." }
      : traces.length > 1 ? { title: "Choisissez un autre tracé", text: "La feuille entière situe le premier tracé du poste." }
      : { title: "Un seul tracé affiché", text: "La feuille à droite situe le même tracé. Aucune nouvelle mesure." }} />;
}
