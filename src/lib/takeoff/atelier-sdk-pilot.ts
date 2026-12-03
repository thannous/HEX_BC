import "server-only";

export function atelierPilotMode(): "sdk" | "native" | undefined {
  if (process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production") return "sdk";
  const localSupabase = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  if (!localSupabase || process.env.VERCEL) return;
  if (process.env.MERGEONE_ATELIER_UI_SDK === "1") return "sdk";
  if (process.env.MERGEONE_ATELIER_WEBMCP === "1") return "native";
}
