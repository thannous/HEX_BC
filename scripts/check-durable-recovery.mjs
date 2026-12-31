// The workflow's HTTP boundary. Only fixed labels and validated counters may be logged.
// Policy: supabase/README.md; HTTP regression: src/test/durable-recovery-command.test.ts.
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_TIMEOUT_MS = 280_000;

class RecoveryCheckError extends Error {
  constructor(reasons) {
    super(reasons.join("; "));
    this.reasons = reasons;
  }
}

function reject(...reasons) {
  throw new RecoveryCheckError(reasons);
}

function readConfiguration() {
  const secret = process.env.CRON_SECRET ?? "";
  const origin = process.env.HEX_APP_URL || process.env.APP_URL || "";
  const rawTimeout = process.env.RECOVERY_TIMEOUT_MS ?? String(MAX_TIMEOUT_MS);
  const timeout = Number(rawTimeout);
  if (!secret.trim() || /[\r\n]/.test(secret) || !/^\d+$/.test(rawTimeout) ||
      !Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) {
    reject("invalid-configuration");
  }
  let url;
  try {
    url = new URL(origin);
  } catch {
    reject("invalid-configuration");
  }
  const localHttp = url.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if ((url.protocol !== "https:" && !localHttp) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    reject("invalid-configuration");
  }
  url.pathname = "/api/internal/workflows/recover";
  return { url, secret, timeout };
}

async function requestRecovery({ url, secret, timeout }) {
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${secret}` },
      redirect: "manual",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      reject("http-error");
    }
    const chunks = [];
    let size = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > MAX_RESPONSE_BYTES) reject("response-too-large");
        chunks.push(chunk);
      }
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      reject("invalid-response");
    }
  } catch (error) {
    if (error instanceof RecoveryCheckError) throw error;
    reject(signal.aborted ? "request-timeout" : "request-failed");
  }
}

function hasCounters(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    keys.every((key) => Number.isSafeInteger(value[key]) && value[key] >= 0);
}

function isDrain(value, keys) {
  return hasCounters(value, keys) && typeof value.skipped === "boolean" &&
    Array.isArray(value.errors) && value.errors.every((error) => typeof error === "string");
}

// The account each e-mail drain gives of its run. A deployment older than this check does not send it.
function isEmailAccount(value) {
  return (!("configurationMissing" in value) || typeof value.configurationMissing === "boolean") &&
    (!("givenUp" in value) || (value.givenUp !== null && typeof value.givenUp === "object" && !Array.isArray(value.givenUp) &&
      Object.entries(value.givenUp).every(([code, count]) =>
        /^[A-Z_]{1,64}$/.test(code) && Number.isSafeInteger(count) && count > 0)));
}

// The steps outside the drains that failed. Absent from a deployment older than this check, which answered 500 instead.
function isStepList(value) {
  return Array.isArray(value) && value.length <= 20 &&
    value.every((step) => typeof step === "string" && /^[a-z]+(?:-[a-z]+)*$/.test(step) && step.length <= 64);
}

const givenUpCount = (account) => Object.values(account?.givenUp ?? {}).reduce((total, count) => total + count, 0);

// One reason per kind of e-mail, without a count: ci-night-alert tells each distinct reason once.
function emailReasons(kind, account) {
  const codes = Object.keys(account?.givenUp ?? {}).sort();
  return [
    ...(account?.configurationMissing ? [`email-configuration-missing ${kind}`] : []),
    ...(codes.length > 0 ? [`email-given-up ${kind} ${codes.join(", ")}`] : []),
  ];
}

function checkResult(body) {
  if (!hasCounters(body, ["recoveredUnknownTakeoffJobs", "dueCount", "dispatchedCount",
    "failedCount", "skippedCount", "deadCount"]) ||
    !Array.isArray(body.failures) || body.failures.length !== body.failedCount ||
    !body.failures.every((failure) => failure !== null && typeof failure === "object" &&
      typeof failure.workId === "string" && typeof failure.message === "string") ||
    !isDrain(body.procurementStorageCleanup, ["claimed", "removed", "failed"]) ||
    !isDrain(body.emailOutbox, ["claimed", "sent", "failed", "dead"]) ||
    ("blocked" in body.emailOutbox && !hasCounters(body.emailOutbox, ["blocked"])) ||
    !isEmailAccount(body.emailOutbox) ||
    ("takeoffCompletionEmail" in body && (!hasCounters(body.takeoffCompletionEmail, ["claimed"]) ||
      typeof body.takeoffCompletionEmail.failed !== "boolean" || !isEmailAccount(body.takeoffCompletionEmail))) ||
    ("assemblyReviewEmail" in body && (!hasCounters(body.assemblyReviewEmail, ["queued", "claimed"]) ||
      typeof body.assemblyReviewEmail.failed !== "boolean" || !isEmailAccount(body.assemblyReviewEmail))) ||
    ("failedSteps" in body && !isStepList(body.failedSteps))) {
    reject("invalid-response");
  }
  const storage = body.procurementStorageCleanup;
  const email = body.emailOutbox;
  // Never stringify the response: error messages and work IDs may contain user data.
  console.log(`Recovery counters ${JSON.stringify({
    recoveredUnknownTakeoffJobs: body.recoveredUnknownTakeoffJobs,
    dueCount: body.dueCount,
    dispatchedCount: body.dispatchedCount,
    failedCount: body.failedCount,
    skippedCount: body.skippedCount,
    deadCount: body.deadCount,
    storageClaimed: storage.claimed,
    storageRemoved: storage.removed,
    storageFailed: storage.failed,
    storageSkipped: storage.skipped,
    storageErrors: storage.errors.length,
    emailClaimed: email.claimed,
    emailSent: email.sent,
    emailFailed: email.failed,
    emailDead: email.dead,
    emailBlocked: email.blocked ?? 0,
    emailSkipped: email.skipped,
    emailErrors: email.errors.length,
    emailGivenUp: givenUpCount(email),
    takeoffEmailClaimed: body.takeoffCompletionEmail?.claimed ?? 0,
    takeoffEmailDrainFailed: body.takeoffCompletionEmail?.failed ?? false,
    takeoffEmailGivenUp: givenUpCount(body.takeoffCompletionEmail),
    assemblyReviewEmailQueued: body.assemblyReviewEmail?.queued ?? 0,
    assemblyReviewEmailClaimed: body.assemblyReviewEmail?.claimed ?? 0,
    assemblyReviewEmailDrainFailed: body.assemblyReviewEmail?.failed ?? false,
    assemblyReviewEmailGivenUp: givenUpCount(body.assemblyReviewEmail),
  })}`);
  // All of them: an e-mail given up is only known by this run, another failure must not hide it.
  const reasons = [
    ...emailReasons("estimate", email),
    ...emailReasons("takeoff-completion", body.takeoffCompletionEmail),
    ...emailReasons("assembly-review", body.assemblyReviewEmail),
    ...(body.failedSteps ?? []).map((step) => `recovery-step-failed ${step}`),
  ];
  if (body.takeoffCompletionEmail?.failed) reasons.push("takeoff-email-drain-unavailable");
  if (body.assemblyReviewEmail?.failed) reasons.push("assembly-review-email-drain-unavailable");
  if ((email.blocked ?? 0) > 0) reasons.push("email-actor-blocked");
  // The sweep that gives a task up is the only one that knows it, as for an e-mail.
  if (body.deadCount > 0) reasons.push("task-given-up intake");
  if (email.dead > 0) reasons.push("retry-budget-exhausted");
  if (storage.skipped || storage.failed > storage.claimed ||
      (storage.errors.length > 0 && storage.failed === 0) ||
      email.failed > email.claimed || (email.errors.length > 0 && email.failed === 0) ||
      (email.skipped && (email.claimed > 0 || email.sent > 0 || email.failed > 0 || email.errors.length > 0))) {
    reasons.push("drain-unavailable");
  }
  if (reasons.length > 0) reject(...reasons);
  if (body.failedCount > 0 || storage.failed > 0 || email.failed > 0) {
    console.log("::warning::Recovery degraded: individual failures remain; inspect the queues. Retryability is not established by this response.");
  } else {
    console.log("Recovery healthy");
  }
}

try {
  checkResult(await requestRecovery(readConfiguration()));
} catch (error) {
  const reasons = error instanceof RecoveryCheckError ? error.reasons : ["check-failed"];
  // scripts/tester-army/nightly-alert.ts reads these lines from the run's annotations.
  for (const reason of reasons) console.error(`::error::Recovery failed: ${reason}`);
  process.exitCode = 1;
}
