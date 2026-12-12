"use client";

import Link from "next/link";
import { LayoutTemplate, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { NativeSelect } from "@/components/ui/native-select";
import { useUserContext } from "@/lib/auth/user-context";
import { previewTemplate } from "@/lib/purchase-orders/template-display";
import type { CompanyBank, OrderTemplate } from "@/lib/purchase-orders/templates";
import { chooseTemplate } from "./actions";

export function useOrderTemplate(data: CompanyBank | null, draft?: OrderTemplate) {
  const [picked, setPicked] = useState("");
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const id = picked || (draft ? "" : data?.bank.preferred);
  const template = data && id && data.bank.models.some(m => m.id === id) ? previewTemplate(data.bank, id) : null;
  const choice = data && template ? { tenantId: data.tenantId, revision: data.revision, id: template.model.id } : null;
  function reload() {
    refresh(() => { setPicked(""); router.refresh(); });
  }
  const picker = (
    <div className={draft ? "flex flex-wrap items-center justify-between gap-2 text-sm" : "flex flex-wrap items-center gap-4 text-sm"}>
      {data ? (
        <label className={draft ? "flex w-full min-w-0 flex-wrap items-center gap-2 font-semibold" : "flex flex-wrap items-center gap-2 font-medium"}>
          {draft && <LayoutTemplate aria-hidden="true" className="size-4 text-muted-foreground" />}
          Modèle d’impression
          <NativeSelect size="sm" wrapperClassName={draft ? "font-normal" : "w-auto"} value={id ?? ""} onChange={e => setPicked(e.target.value)}>
            {draft && <option value="">{draft.model.title} (actuel)</option>}
            {data.bank.models.map(m => <option key={m.id} value={m.id}>
              {m.title}{m.id === data.bank.preferred ? " (par défaut)" : ""}
            </option>)}
          </NativeSelect>
        </label>
      ) : <span role="alert">{draft && `Modèle actuel · ${draft.model.title}. `}Modèles indisponibles.</span>}
      <Link href="/dashboard/orders/templates" target="_blank" rel="noopener" className="text-primary underline">Voir les modèles</Link>
      {draft
        ? <IconButton type="button" label="Actualiser les modèles" icon={<RefreshCw aria-hidden="true" />} loading={refreshing} onClick={reload} />
        : <Button type="button" size="sm" variant="ghost" disabled={refreshing} onClick={reload}>Actualiser les modèles</Button>}
    </div>
  );
  return { picker, choice: refreshing ? null : choice, template };
}

export function DraftTemplatePicker({ library, tenantId, revision, orderId, template }: {
  library: CompanyBank | null; tenantId: string; revision: number; orderId: string; template: OrderTemplate;
}) {
  const { profile, tenantId: active } = useUserContext();
  const canEdit = active === tenantId && (profile?.tenant_role === "admin" || profile?.tenant_role === "engineer");
  const { picker, choice } = useOrderTemplate(canEdit && library?.tenantId === tenantId ? library : null, template);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  if (!canEdit) return null;
  return (
    <div className="no-print mt-4 min-w-0 space-y-2 rounded-card border border-border bg-surface px-4 py-4 shadow-card">
      {picker}
      {choice && <Button type="button" disabled={pending} onClick={() => start(async () => {
        setFailed(false);
        try {
          if (await chooseTemplate(orderId, revision, choice)) router.refresh();
          else setFailed(true);
        } catch { setFailed(true); }
      })}>Appliquer au brouillon</Button>}
      {failed && <p role="alert">Le modèle n’a pas été appliqué. Rechargez le bon et vérifiez son état.</p>}
    </div>
  );
}
