"use client";

import { useEffect, useState } from "react";
import { previewCreationCode } from "@/app/dashboard/admin/nomenclature/actions";
import type { Entity } from "@/app/dashboard/admin/nomenclature/model";

export function CreationCode({ kind, name }: { kind: Entity["kind"]; name: string }) {
  const [preview, setPreview] = useState<{ name: string; code: string; automatic: boolean } | null>(null);
  useEffect(() => {
    if (!name.trim()) return;
    let active = true;
    const timer = setTimeout(() => {
      void previewCreationCode(kind, name).then(result => {
        if (active) setPreview(result ? { name, ...result } : null);
      }).catch(() => { /* An unavailable preview must not block creation. */ });
    }, 450);
    return () => { active = false; clearTimeout(timer); };
  }, [kind, name]);
  if (!preview || preview.name !== name) return null;
  return <span className="block col-span-full text-xs text-muted-foreground" aria-live="polite">
    Code proposé <strong>{preview.code}</strong> · {preview.automatic
      ? "Attribution à la création, modifiable dans Nomenclature."
      : "À appliquer dans Nomenclature après création."}
  </span>;
}
