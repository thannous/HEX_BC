"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useUserContext } from "@/lib/auth/user-context";
import { previewTemplate } from "@/lib/purchase-orders/template-display";
import type { CompanyBank, OrderTemplate } from "@/lib/purchase-orders/templates";
import { chooseTemplate } from "./actions";

export function useOrderTemplate(data: CompanyBank | null, draft = false) {
  const [picked, setPicked] = useState("");
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const id = picked || (draft ? "" : data?.bank.preferred);
  const template = data && id && data.bank.models.some(m => m.id === id) ? previewTemplate(data.bank, id) : null;
  const choice = data && template ? { tenantId: data.tenantId, revision: data.revision, id: template.model.id } : null;
  const picker = (
    <div className="flex flex-wrap items-center gap-4 text-sm">
      {data ? (
        <label className="flex flex-wrap items-center gap-2 font-medium">
          Modèle d’impression
          <NativeSelect size="sm" wrapperClassName="w-auto" value={id ?? ""} onChange={e => setPicked(e.target.value)}>
            {draft && <option value="">Conserver le modèle du bon</option>}
            {data.bank.models.map(m => <option key={m.id} value={m.id}>
              {m.title}{m.id === data.bank.preferred ? " (par défaut)" : ""}
            </option>)}
          </NativeSelect>
        </label>
      ) : <span role="alert">Modèles indisponibles.</span>}
      <Link href="/dashboard/orders/templates" target="_blank" rel="noopener" className="text-primary underline">Voir les modèles</Link>
      <Button type="button" size="sm" variant="ghost" disabled={refreshing} onClick={() => refresh(() => { setPicked(""); router.refresh(); })}>Actualiser les modèles</Button>
    </div>
  );
  return { picker, choice: refreshing ? null : choice, template };
}

export function DraftTemplatePicker({ library, tenantId, revision, orderId, template }: {
  library: CompanyBank | null; tenantId: string; revision: number; orderId: string; template: OrderTemplate;
}) {
  const { profile, tenantId: active } = useUserContext();
  const canEdit = active === tenantId && (profile?.tenant_role === "admin" || profile?.tenant_role === "engineer");
  const { picker, choice } = useOrderTemplate(canEdit && library?.tenantId === tenantId ? library : null, true);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  if (!canEdit) return null;
  return (
    <div className="no-print mx-auto mb-4 max-w-[210mm] space-y-2">
      <p className="text-sm">Modèle du brouillon · <strong>{template.model.title}</strong></p>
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
