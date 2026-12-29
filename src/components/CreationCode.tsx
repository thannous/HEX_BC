"use client";

import { useEffect, useState } from "react";
import { previewCreationCode } from "@/app/dashboard/admin/nomenclature/actions";
import type { Entity } from "@/app/dashboard/admin/nomenclature/model";

export function CreationCode({ kind, name, reference }: { kind: Entity["kind"]; name: string; reference?: string }) {
  const [preview, setPreview] = useState<{ name: string; reference?: string; code: string; automatic: boolean } | null>(null);
  useEffect(() => {
    // The preview action rejects either field above 500 characters. Keep the edit local.
    if (name.length > 500 || (reference?.length ?? 0) > 500) return;
    if (!name.trim() && !reference?.trim()) return;
    let active = true;
    const timer = setTimeout(() => {
      void previewCreationCode(kind, name, reference).then(result => {
        if (active) setPreview(result ? { name, reference, ...result } : null);
      }).catch(() => { /* An unavailable preview must not block creation. */ });
    }, 450);
    return () => { active = false; clearTimeout(timer); };
  }, [kind, name, reference]);
  if (!preview || preview.name !== name || preview.reference !== reference) return null;
  return <span className="block col-span-full text-xs text-muted-foreground" aria-live="polite">
    Code proposé <strong>{preview.code}</strong>. {preview.automatic
      ? "Vous pourrez le modifier après la création."
      : "Vous pourrez l'appliquer dans la fiche après la création."}
  </span>;
}
