import { canWriteEstimateWorkflows, type EstimateTenantRole } from "./write-role";
export { canWriteEstimateWorkflows } from "./write-role";
import { forbidden } from "@/lib/http/api-response";

export function assertCanWriteEstimateWorkflows(role: EstimateTenantRole) {
  if (canWriteEstimateWorkflows(role)) {
    return;
  }

  throw forbidden(
    "Cette action est réservée aux administrateurs et aux chiffreurs.",
    undefined,
    "ESTIMATE_WRITE_ROLE_REQUIRED"
  );
}
