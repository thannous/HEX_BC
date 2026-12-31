import { describe, expect, it, vi } from "vitest";

import {
  assemblyReviewEmailWording, deliverAssemblyReviewEmail, type AssemblyReviewEmailClaim,
} from "@/lib/estimates/assembly-review-email";

const queuedAt = "2026-12-19T08:00:00.000Z";
const sendingAt = new Date("2026-12-19T08:00:05Z");
const claim: AssemblyReviewEmailClaim = {
  id: "9a400000-0000-4000-8000-000000000021",
  lease_token: "9a400000-0000-4000-8000-000000000022",
  recipient_email: "validatrice@example.test",
  pending_count: 7,
  attempt_count: 1,
  created_at: queuedAt,
};
const env = {
  EMAIL_DELIVERY_MODE: "live",
  EMAIL_FROM: "Ouvrages <no-reply@example.test>",
  RESEND_API_KEY: "fictional-key",
  MERGEONE_TAKEOFF_EMAIL_ORIGIN: "https://estimates.example.test",
};

function fixture(send = vi.fn().mockResolvedValue({ data: { id: "fixture-provider-id" }, error: null })) {
  return { settle: vi.fn().mockResolvedValue(undefined), send };
}

describe("the e-mail of the ouvrages that wait for a validation", () => {
  it("tells how many wait, what that blocks, and opens the library on them", async () => {
    const io = fixture();
    await deliverAssemblyReviewEmail(claim, io, env, sendingAt);

    expect(io.send).toHaveBeenCalledWith({
      from: "Ouvrages <no-reply@example.test>",
      to: "validatrice@example.test",
      subject: "7 ouvrages attendent une validation",
      text: expect.stringContaining("https://estimates.example.test/dashboard/estimates/assemblies?statut=a-valider"),
    }, "assembly-review/9a400000-0000-4000-8000-000000000021");
    const { text } = io.send.mock.calls[0][0];
    expect(text).toContain("Tant qu'ils ne sont pas validés, ils ne peuvent pas entrer dans un devis.");
    expect(text).toContain("au plus une fois par jour");
    expect(io.settle).toHaveBeenCalledExactlyOnceWith({ state: "sent", providerId: "fixture-provider-id" });
  });

  it("agrees in the singular", () => {
    const { subject, text } = assemblyReviewEmailWording(1, "https://estimates.example.test/x");
    expect(subject).toBe("1 ouvrage attend une validation");
    expect(text).toContain("Tant qu'il n'est pas validé, il ne peut pas entrer dans un devis.");
    expect(text).toContain("Ouvrir l'ouvrage à valider");
  });

  it("goes to the test mailbox, the written recipient in the subject, while delivery is redirected", async () => {
    const io = fixture();
    await deliverAssemblyReviewEmail(claim, io,
      { ...env, EMAIL_DELIVERY_MODE: "redirect", EMAIL_REDIRECT_TO: "collector@example.test" }, sendingAt);

    expect(io.send.mock.calls[0][0]).toMatchObject({
      to: "collector@example.test",
      subject: "[TEST → validatrice@example.test] 7 ouvrages attendent une validation",
    });
  });

  it.each([
    ["no origin", { ...env, MERGEONE_TAKEOFF_EMAIL_ORIGIN: undefined }],
    ["an origin with a path", { ...env, MERGEONE_TAKEOFF_EMAIL_ORIGIN: "https://estimates.example.test/ailleurs" }],
    ["no sender", { ...env, EMAIL_FROM: " " }],
    ["a redirection without its mailbox", { ...env, EMAIL_DELIVERY_MODE: "redirect" }],
  ])("sends nothing with %s and tries again later", async (_label, configuration) => {
    const io = fixture();
    await deliverAssemblyReviewEmail(claim, io, configuration, sendingAt);

    expect(io.send).not.toHaveBeenCalled();
    expect(io.settle).toHaveBeenCalledExactlyOnceWith({
      state: "pending", code: "DELIVERY_CONFIGURATION_UNAVAILABLE", retryAt: "2026-12-19T08:01:05.000Z",
    });
  });

  it("never sends to an address that is not one mailbox", async () => {
    const io = fixture();
    await deliverAssemblyReviewEmail({ ...claim, recipient_email: "a@example.test, b@example.test" }, io, env, sendingAt);

    expect(io.send).not.toHaveBeenCalled();
    expect(io.settle).toHaveBeenCalledExactlyOnceWith({ state: "failed", code: "RECIPIENT_UNAVAILABLE" });
  });

  it("stops once the provider may have forgotten the key of the first attempt", async () => {
    const io = fixture();
    await deliverAssemblyReviewEmail({ ...claim, attempt_count: 2 }, io, env, new Date("2026-12-20T07:00:00Z"));

    expect(io.send).not.toHaveBeenCalled();
    expect(io.settle).toHaveBeenCalledExactlyOnceWith({ state: "failed", code: "IDEMPOTENCY_WINDOW_EXPIRED" });
  });

  it.each([
    ["a lost answer", vi.fn().mockRejectedValue(new Error("socket")), "PROVIDER_OUTCOME_UNKNOWN"],
    ["a server error", vi.fn().mockResolvedValue({ data: null, error: { name: "internal_server_error", statusCode: 500 } }),
      "PROVIDER_OUTCOME_UNKNOWN"],
    ["a rate limit", vi.fn().mockResolvedValue({ data: null, error: { name: "rate_limit_exceeded", statusCode: 429 } }),
      "PROVIDER_RATE_LIMITED"],
  ])("tries again under the same key after %s", async (_label, send, code) => {
    const io = fixture(send);
    await deliverAssemblyReviewEmail({ ...claim, attempt_count: 2 }, io, env, sendingAt);

    expect(io.settle).toHaveBeenCalledExactlyOnceWith({ state: "pending", code, retryAt: "2026-12-19T08:05:05.000Z" });
  });

  it.each([
    ["a refusal", { name: "validation_error", statusCode: 422 }, "PROVIDER_REJECTED"],
    ["a key already used for another message", { name: "invalid_idempotent_request", statusCode: 409 },
      "PROVIDER_IDEMPOTENCY_CONFLICT"],
  ])("gives up after %s", async (_label, error, code) => {
    const io = fixture(vi.fn().mockResolvedValue({ data: null, error }));
    await deliverAssemblyReviewEmail(claim, io, env, sendingAt);

    expect(io.settle).toHaveBeenCalledExactlyOnceWith({ state: "failed", code });
  });

  it("gives up at the last attempt instead of scheduling another", async () => {
    const io = fixture(vi.fn().mockRejectedValue(new Error("socket")));
    await deliverAssemblyReviewEmail({ ...claim, attempt_count: 6 }, io, env, sendingAt);

    expect(io.settle).toHaveBeenCalledExactlyOnceWith({ state: "failed", code: "PROVIDER_OUTCOME_UNKNOWN" });
  });
});
