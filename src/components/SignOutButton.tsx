"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { LogOutIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";

/**
 * Signs the member out. An icon with its name as a tooltip by default; with `labelClassName`, the icon and its name as
 * text (the shell's rail shows it when it opens to its full form, its « Menu » always).
 */
export function SignOutButton({ className, tooltipSide = "bottom", labelClassName }: {
  className?: string;
  tooltipSide?: "bottom" | "right";
  labelClassName?: string;
}) {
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

  const icon = <LogOutIcon aria-hidden="true" strokeWidth={1.75} className="size-4.5" />;
  if (labelClassName !== undefined) {
    return (
      <Button variant="ghost" loading={loading} onClick={() => void onClick()} className={className}>
        {icon}
        <span className={labelClassName}>Se déconnecter</span>
      </Button>
    );
  }

  return (
    <IconButton
      label="Se déconnecter"
      icon={icon}
      loading={loading}
      onClick={() => void onClick()}
      className={className ?? "text-on-dark/60 hover:bg-on-dark/10 hover:text-on-dark focus-visible:outline-on-dark/50"}
      tooltipSide={tooltipSide}
    />
  );
}
