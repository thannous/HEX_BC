import { forbidden } from "@/lib/http/api-error";

export function ensureEngineerOrAdmin(role: string) {
  if (role !== "engineer" && role !== "admin") {
    throw forbidden("Votre rôle ne permet pas cette action. Demandez à un administrateur.");
  }
}
