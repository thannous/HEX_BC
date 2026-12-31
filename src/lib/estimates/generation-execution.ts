import "server-only";

import { randomUUID } from "node:crypto";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { ApiError, conflict, internalError, mapSupabaseError } from "@/lib/http/api-response";
import type { Database } from "@/types/database";

const EXECUTION_LOST = "ESTIMATE_GENERATION_EXECUTION_LOST";

type GenerationExecution = {
  token: string;
  requireActive: () => Promise<void>;
};

export function isEstimateGenerationExecutionLost(error: unknown) {
  return error instanceof ApiError && error.code === EXECUTION_LOST;
}

export function mapEstimateGenerationWriteError(error: PostgrestError, message: string) {
  return error.message === "estimate_generation_execution_lost"
    ? conflict("Le verrou de génération a expiré. Relancez la génération.", undefined, EXECUTION_LOST)
    : mapSupabaseError(error, message);
}

export async function withEstimateGenerationExecution<T>(input: {
  supabase: SupabaseClient<Database>;
  versionId: string;
  operation: "structure_draft";
  pageSessionId: string | null | undefined;
  useAi: boolean;
  run: (execution: GenerationExecution) => Promise<T>;
}) {
  const pageLockRequired = () =>
    conflict("Le verrou de cette page n’est plus actif. Réessayez depuis cette page.", undefined, "LOCK_REQUIRED");
  if (!input.pageSessionId) throw pageLockRequired();

  const tokenArgs = {
    p_version_id: input.versionId,
    p_operation: input.operation,
    p_token: randomUUID(),
  };
  const { data, error } = await input.supabase.rpc("acquire_estimate_generation_execution", {
    ...tokenArgs,
    p_draft_lock_session_id: input.pageSessionId,
    p_use_ai: input.useAi,
  });

  if (error?.message === "estimate_generation_page_lock_required") throw pageLockRequired();
  if (error) {
    throw mapSupabaseError(error, "Impossible de réserver la génération du devis.");
  }

  const admission = data?.[0];
  if (admission?.status === "busy") {
    throw conflict(
      "Une génération est déjà en cours pour cette version.",
      { retry_after_seconds: admission.retry_after_seconds },
      "ESTIMATE_GENERATION_IN_PROGRESS"
    );
  }
  if (admission?.status === "quota_exceeded" && input.useAi) {
    throw conflict(
      "Une génération IA a déjà été lancée récemment. Réessayez après le délai indiqué.",
      { retry_after_seconds: admission.retry_after_seconds },
      "ESTIMATE_AI_GENERATION_BUDGET_EXCEEDED"
    );
  }
  if (admission?.status !== "acquired") {
    throw internalError("Impossible de réserver la génération du devis.");
  }

  try {
    return await input.run({
      token: tokenArgs.p_token,
      requireActive: async () => {
        const { error } = await input.supabase.rpc("require_estimate_generation_execution", tokenArgs);
        if (error) throw mapEstimateGenerationWriteError(error, "Impossible de vérifier le verrou de génération.");
      },
    });
  } finally {
    try {
      const { error: releaseError } = await input.supabase.rpc("release_estimate_generation_execution", tokenArgs);
      if (releaseError) throw releaseError;
    } catch (releaseError) {
      console.error("estimate.generation.execution_release_failed", {
        operation: input.operation,
        version_id: input.versionId,
        error: releaseError,
      });
    }
  }
}
