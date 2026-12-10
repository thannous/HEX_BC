"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NativeSelect } from "@/components/ui/native-select";
import { loadReperage, reperagePageUrl } from "@/app/dashboard/affaires/_actions/takeoff-reperage";
import { loadTakeoffVerticalRegisterAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register";
import { downloadBlob } from "@/lib/browser-download";
import { sanitizeFilenameSegment } from "@/lib/estimates/legacy-export-projection";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { buildVerticalExport, buildingLabel, VerticalExportError } from "@/lib/takeoff/reperage/export-model";
import { identity, type Reperage } from "@/lib/takeoff/reperage/model";

const formats = {
  plan: ["Plan de repérage (PDF)", "Plan-de-reperage"],
  section: ["Synoptique des colonnes (PDF)", "Synoptique-des-colonnes"],
  workbook: ["Nomenclature (Excel)", "Nomenclature"],
} as const;
type Format = keyof typeof formats;
type Props = {
  projectId: string;
  projectName: string;
  buildings: string[];
  disabled?: boolean;
  revision: number;
  stackRevision: number;
  reperage?: Reperage;
};

export function VerticalExportMenu({
  projectId,
  projectName,
  buildings,
  disabled,
  revision,
  stackRevision,
  reperage,
}: Props) {
  const [chosen, choose] = useState(buildings[0]);
  const building = buildings.includes(chosen) ? chosen : buildings[0];
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const working = useRef(false);
  async function generate(format: Format) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const data = reperage ?? unwrapTakeoffActionResult(await loadReperage(projectId));
      if (!data) throw new VerticalExportError("Le repérage est temporairement indisponible.");
      if (data.register_revision !== revision || data.stack_revision !== stackRevision)
        throw new VerticalExportError("Les niveaux ou la rubrique ont changé. Rechargez la page avant d’exporter.");
      const stored = unwrapTakeoffActionResult(await loadTakeoffVerticalRegisterAction(projectId));
      const model = buildVerticalExport(data, stored, building);
      const now = new Date();
      const title = { project: projectName, building, date: now.toLocaleDateString("fr-FR") };
      let bytes: Uint8Array;
      if (format === "workbook") {
        const { makeVerticalWorkbook } = await import("@/lib/takeoff/reperage/export-workbook");
        bytes = await makeVerticalWorkbook(model, title);
      } else if (format === "section") {
        const { makeSectionPdf } = await import("@/lib/takeoff/reperage/export-section-pdf");
        bytes = await makeSectionPdf(model, title);
      } else {
        const { makePlanPdf } = await import("@/lib/takeoff/reperage/export-plan-pdf");
        bytes = await makePlanPdf(model, title, async (plan) => {
          const url = unwrapTakeoffActionResult(await reperagePageUrl(projectId, building, identity(plan)));
          const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(60000) });
          if (!response.ok)
            throw new VerticalExportError("La feuille « " + plan.document_name + " » est inaccessible.");
          return response.arrayBuffer();
        });
      }
      const filename = [
        formats[format][1],
        sanitizeFilenameSegment(projectName, "affaire").slice(0, 70),
        sanitizeFilenameSegment(buildingLabel(building), "batiment").slice(0, 70),
        now.toLocaleDateString("sv-SE"),
      ].join("-");
      const xlsx = format === "workbook";
      downloadBlob(
        new Blob([new Uint8Array(bytes)], {
          type: xlsx ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf",
        }),
        filename + (xlsx ? ".xlsx" : ".pdf"),
      );
    } catch (reason) {
      setError(
        reason instanceof VerticalExportError
          ? reason.message
          : "Impossible de générer le fichier. Vérifiez les données et les feuilles liées.",
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {buildings.length > 1 && (
        <NativeSelect
          aria-label="Bâtiment à exporter"
          value={building}
          disabled={disabled || busy}
          onChange={(e) => choose(e.target.value)}
        >
          {buildings.map((b) => (
            <option key={b} value={b}>
              {buildingLabel(b)}
            </option>
          ))}
        </NativeSelect>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="sm" variant="outline" />}
          disabled={disabled || busy || !buildings.length}
        >
          {busy ? "Export en cours…" : "Exporter"}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {(Object.keys(formats) as Format[]).map((format) => (
            <DropdownMenuItem key={format} onSelect={() => void generate(format)}>
              {formats[format][0]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {error && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
