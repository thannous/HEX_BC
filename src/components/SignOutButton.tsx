"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { LogOutIcon } from "lucide-react";

import { IconButton } from "@/components/ui/icon-button";

export function SignOutButton({ className, tooltipSide = "bottom" }: { className?: string; tooltipSide?: "bottom" | "right" }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function onClick() {
    setLoading(true);
    try {
      // Load the browser Supabase SDK only on explicit sign-out so the shell does not
      // ship ~235 KB raw (~60 KB gzip) of @supabase/supabase-js on every dashboard route.
      const { createSupabaseBrowserClient } = await import("@/lib/supabase/client");
      const supabase = createSupabaseBrowserClient();
      await supabase.auth.signOut();
      router.push("/login");
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <IconButton
      label="Se déconnecter"
      icon={<LogOutIcon aria-hidden="true" strokeWidth={1.75} className="size-4.5" />}
      loading={loading}
      onClick={() => void onClick()}
      className={className ?? "text-on-dark/60 hover:bg-on-dark/10 hover:text-on-dark focus-visible:outline-on-dark/50"}
      tooltipSide={tooltipSide}
    />
  );
}
