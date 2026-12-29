"use client";

import { useEffect, useRef, useState } from "react";

/** A write can be retried until it returns an id. A delayed or failed redirect cannot repeat the write. */
export function useSingleSubmission() {
  const attempt = useRef<{ active: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const [completedId, setCompletedId] = useState<string | null>(null);

  // Back or a hidden React Activity must not be pulled into the receipt's page.
  useEffect(() => () => {
    if (attempt.current) attempt.current.active = false;
  }, []);

  async function submit(action: () => Promise<string | null>, onSuccess: (id: string) => void) {
    if (attempt.current) return;
    const current = { active: true };
    attempt.current = current;
    setPending(true);
    let id: string | null = null;
    try {
      id = await action();
      if (!id) return;
      setCompletedId(id);
      if (current.active) onSuccess(id);
    } finally {
      if (!id) attempt.current = null;
      setPending(false);
    }
  }

  return { pending, completedId, submit };
}
