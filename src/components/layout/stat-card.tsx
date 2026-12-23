import type { ReactNode } from "react";

import { KeyFigure, type KeyFigureProps } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";

/** Former name of `KeyFigure` in a `StatGrid`, drawn by it. New and corrected screens write `KeyFigure`. */
export function StatCard(props: Readonly<Pick<KeyFigureProps, "label" | "value" | "tone" | "className">>) {
  return <KeyFigure {...props} />;
}

/** Former name of `<KeyFigureGrid framed>`, drawn by it. New and corrected screens write `KeyFigureGrid`. */
export function StatGrid(props: Readonly<{ children: ReactNode; label?: string; className?: string }>) {
  return <KeyFigureGrid framed {...props} />;
}
