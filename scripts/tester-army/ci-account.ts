import { randomBytes } from "node:crypto";

// The runner masks even eight consecutive characters shared with a credential.
// Separate groups of six hex digits with a non-UUID character so that masking
// never rewrites a trace ID in a downloaded measurement or order (#1843).
function identity() {
  return randomBytes(18).toString("hex").replace(/.{6}/g, "$&x");
}

export function createArmyCiAccount() {
  return { email: `army-ci-${identity()}@example.test`, password: `${identity()}-Aa1!` };
}
