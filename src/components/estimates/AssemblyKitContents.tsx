"use client";

import { isAutomaticAssemblyKfo } from "@/lib/estimates/assembly-kfo";
import { ProductEditLink } from "@/components/products/ProductEditLink";
import { Disclosure } from "@/components/ui/disclosure";
import { useState } from "react";
import useSWR from "swr";
import { Box, Layers } from "lucide-react";
import { fetchEstimateAssembly, type EstimateAssemblyLaborRole } from "@/lib/estimates/assemblies-client";
import { PRECISE_FORMAT } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import { readLineHoursPerUnit } from "@/lib/estimates/assembly-article-link";
import { displayUnit } from "@/lib/units/display";
import { formatHours } from "./assembly-cost-preview";
import { formatHourlyRate, metadataRecord } from "./assembly-editor-draft";
import { AssemblyIllustration } from "./AssemblyIllustration";

export function ComponentKind({ kit = false }: { kit?: boolean }) {
  const Icon = kit ? Layers : Box;
  return <span className={"inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium " +
    (kit ? "bg-info-subtle text-info" : "bg-muted text-muted-foreground")}>
    <Icon className="size-3.5" aria-hidden="true" />{kit ? "Sous-kit" : "Article"}
  </span>;
}

export function LaborRate({ roles, id }: { roles: EstimateAssemblyLaborRole[]; id: string | null }) {
  const role = roles.find((item) => item.id === id);
  if (!role) return id ? "Métier indisponible" : "—";
  return <>{role.name}<span className="block text-xs">{formatHourlyRate(role.hourly_rate_cents)}</span></>;
}


export function KitContents({ id, expanded = false, laborRoles }: {
  id: string; expanded?: boolean; laborRoles: EstimateAssemblyLaborRole[];
}) {
  const [open, setOpen] = useState(expanded);
  const { data, error } = useSWR(open && id ? ["assembly-contents", id] : null, () => fetchEstimateAssembly(id),
    { revalidateOnMount: true, dedupingInterval: 0 });
  if (!id) return null;
  return <Disclosure label="Détail de la composition" className="mt-1 text-xs" open={open} onOpenChange={setOpen}>
    {open && (error ? <p role="alert">Composition indisponible.</p> : !data ? <p>Chargement…</p> :
      <div className="mt-2 grid gap-2 border-l border-info-border pl-4">
        {data.items.map(line => <div key={line.id} className="flex flex-wrap items-center gap-2">
          <AssemblyIllustration title={line.title} type={line.cost_type} className="size-7" />
          <span className="grow">{line.default_quantity ?? "—"} {displayUnit(line.unit)} ×{" "}
            <ProductEditLink productId={line.product_id}>{line.title}</ProductEditLink>
          </span>
          {line.cost_type !== "labor" && <span className="text-info">
            {line.unit_cost_ht_cents ? formatEUR(line.unit_cost_ht_cents) + " / " + (line.unit || "u") :
              zeroLabel(line.source_metadata, "supply_reason", line.linked_article?.has_reference_price)}
            <span className="block">{isAutomaticAssemblyKfo(line.k_fo ?? 1, line.source_metadata, line.supply_type_id)
              ? "K FO " + PRECISE_FORMAT.format(line.k_fo ?? 1) + " · automatique"
              : "K FO fixe " + PRECISE_FORMAT.format(line.k_fo ?? 1)}</span>
          </span>}
          {line.labor_role_id && <span><LaborRate roles={laborRoles} id={line.labor_role_id} /></span>}
          <span className="text-warning">{line.h_mo ? formatHours(line.h_mo) :
            roundedTimeLabel(line.source_metadata, line.default_quantity)}
            <span className="block">K MO {PRECISE_FORMAT.format(line.k_mo ?? 1)}</span>
          </span>
        </div>)}
        {data.members?.map(member => <div key={member.id}>
          <ComponentKind kit /> {member.quantity} × {member.child_assembly?.name}
          <KitContents id={member.child_assembly_id} laborRoles={laborRoles} />
        </div>)}
      </div>)}
  </Disclosure>;
}

function roundedTimeLabel(metadata: unknown, quantity: number | null) {
  const rate = quantity && quantity > 0 ? readLineHoursPerUnit(metadataRecord(metadata), quantity, 0) : null;
  return rate ? rate.toLocaleString("fr-FR", { maximumFractionDigits: 4 }) + " h par unité · total arrondi" :
    zeroLabel(metadata, "labor_reason");
}

function zeroLabel(metadata: unknown, key: string, validatedPrice?: boolean) {
  const reason = metadataRecord(metadata)[key];
  if (reason === "third") return "Fourni par un tiers";
  if (reason === "included") return "Déjà inclus";
  if (reason === "zero" || validatedPrice) return "Zéro confirmé";
  return key === "labor_reason" ? "Temps inconnu" : "Prix inconnu";
}
