"use client";

import { useRouter } from "next/navigation";

import { readEstimateLineTakeoffPlan } from "@/app/dashboard/_actions/estimate-takeoff";
import { useToast } from "@/components/feedback/toast-provider";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

export function OpenEstimateTakeoffMenuItem({ versionId, lineId }: { versionId: string; lineId: string }) {
  const router = useRouter();
  const toast = useToast();
  const failure = "Impossible d’ouvrir le métré de cette ligne";
  async function open() {
    try {
      const result = await readEstimateLineTakeoffPlan(versionId, lineId);
      if (result.ok) router.push(result.href);
      else toast.error({ title: failure, description: result.error });
    } catch {
      toast.error({ title: failure });
    }
  }
  return <DropdownMenuItem className="px-2.5 py-2" onSelect={() => void open()}>
    Ouvrir le métré de cette ligne
  </DropdownMenuItem>;
}
