"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { downloadBlob } from "@/lib/browser-download";
import { userErrorMessage } from "@/lib/http/user-error-message";
import type { exportMetreDxf } from "@/lib/takeoff/metre-dxf";

export function MetreDxfDownload({ label, prepare }: {
  label: string;
  prepare: () => Parameters<typeof exportMetreDxf> | Promise<Parameters<typeof exportMetreDxf>>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  async function download() {
    setBusy(true);
    setMessage("");
    try {
      const [{ exportMetreDxf: write }, args] = await Promise.all([import("@/lib/takeoff/metre-dxf"), prepare()]);
      if (!active.current) return;
      const file = write(...args);
      downloadBlob(new Blob([file.text], { type: "application/dxf" }), file.filename);
      setMessage(file.filename + (file.missing ? " · Surfaces sans contour exportable : " + file.missing : ""));
    } catch (cause) {
      if (active.current) setMessage(userErrorMessage(cause, "L’export DXF a échoué."));
    } finally {
      if (active.current) setBusy(false);
    }
  }
  return <div>
    <Button size="sm" variant="outline" disabled={busy} onClick={() => void download()}>{label}</Button>
    {message && <p role="status" className="text-xs">{message}</p>}
  </div>;
}
