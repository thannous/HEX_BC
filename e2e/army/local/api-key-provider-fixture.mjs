// Test-only. Preloaded with NODE_OPTIONS --import, after chatgpt-provider-fixture.mjs, by the takeoff lab's own
// development server (takeoff-lab.e2e.ts, LAB05) and by the ChatGPT journeys' MergeOne local server. No product code
// imports it, and it refuses to install itself anywhere else.
//
// 1. The Keychain's stand-in, on the takeoff lab's development server only. CI runs on Linux, without a Keychain. This
//    puts an in-memory store on the global that src/lib/ai/access/secret-store.ts honours only in a development server
//    with E2E_ARMY=1 (never a production build). It holds the key in this process's memory: no file, gone at exit. It
//    decodes exactly what MergeOne writes: it proves the wiring, not the real Keychain. The ChatGPT journeys' built
//    server seals the key in its private profile instead, as a real MergeOne local server without a Keychain does
//    (MERGEONE_AI_PROFILE_ENCRYPTION_KEY, one random key per server).
// 2. OpenAI's API at its HTTP boundary, for a personal key: the API's model list (not the subscription's), the
//    input token count, and Responses answered from the fictional plan's independent truth (12,5 m of copper
//    pipe, four valves). A reading against the affaire's list of items (its prompt carries a MANIFESTE) answers each
//    item asked, as the manifest names it: « not found » when several are asked, two units on the first page it owns
//    when one is asked alone (a new measure of that item). The automatic method's second count gets the same truth. Every request is checked (fixed origin, key, store false, Standard tier, no cache
//    write, bounded output, model and effort the key may use). Mode « echo » returns the key in the answer (once
//    escaped in the JSON, once literal), the model id and the request id, as a provider bug would. The journey gives only the key's SHA-256
//    (ARMY_API_KEY_CONTROL); the transport log never holds the key.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { agreeingControl, isControlPrompt } from "../../../scripts/tester-army/takeoff-worker-control-answer.mjs";

const development = process.env.NODE_ENV !== "production" && process.env.E2E_ARMY === "1";
const localRuntime = process.env.MERGEONE_LOCAL_RUNTIME === "1" && URL.parse(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")?.hostname === "127.0.0.1";
if (!development && !localRuntime) {
  throw new Error("api-key-provider-fixture.mjs installs only in an Army development server or in the journeys' MergeOne local server.");
}

if (development) {
  const values = new Map();
  globalThis[Symbol.for("mergeone.e2e.aiSecretStore")] = {
    kind: "e2e-memory",
    placeLabel: "Trousseau de test",
    read: (service, account) => values.get(`${service}\u0000${account}`) ?? null,
    write: (service, account, value) => { values.set(`${service}\u0000${account}`, value); },
    remove: (service, account) => { values.delete(`${service}\u0000${account}`); },
  };
}

const REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const EFFORTS = {
  "gpt-6.1-terra": ["none", ...REASONING_EFFORTS], "gpt-6.1-sol": REASONING_EFFORTS,
  "gpt-6.3-astra": REASONING_EFFORTS, "gpt-6.2-astra": REASONING_EFFORTS, "gpt-6.2-sol": REASONING_EFFORTS,
};
const COUNTED_INPUT_TOKENS = 40_000;
const control = () => JSON.parse(readFileSync(process.env.ARMY_API_KEY_CONTROL, "utf8"));
const log = (entry) => appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "api-key-fixture", ...entry }) + "\n");
const json = (body, status = 200, requestId = "req_army_api_key") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-request-id": requestId } });

const previousFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  const authorization = new Headers(init?.headers).get("authorization") ?? "";
  const voice = url.pathname === "/v1/live/sessions";
  // Keep the subscription's requests separate. Never forward a voice session, even with missing credentials.
  const personal = url.origin === "https://api.openai.com" && authorization.startsWith("Bearer sk-");
  if (!voice && !personal) return previousFetch(input, init);
  const { keySha256, mode } = control();
  const sentKey = authorization.slice("Bearer ".length);
  assert(personal && createHash("sha256").update(sentKey).digest("hex") === keySha256, "Only the journey's fictional key may reach the API fixture.");
  assert.equal(init?.redirect, "error", "A request carrying a key never follows a redirect.");
  if (voice) {
    // ASSIST06 exercises the real startup path. Refuse before a provider WebSocket could be opened.
    assert(url.href === "https://api.openai.com/v1/live/sessions" && init.method === "POST", "Unexpected voice transport.");
    const { session, transport } = JSON.parse(init.body);
    assert(session?.store === false && transport?.type === "webrtc" && transport?.sdp === "v=0 fake offer with candidates", "Unexpected voice session.");
    await log({ operation: "voice", keyMatched: true, status: 401 });
    return json({ error: { message: "Fictional session refused." } }, 401);
  }
  if (mode === "refused") {
    await log({ operation: url.pathname === "/v1/models" ? "models" : "responses", refused: true });
    return json({ error: { message: "Incorrect API key provided.", type: "invalid_request_error", code: "invalid_api_key" } }, 401);
  }
  if (url.pathname === "/v1/models") {
    assert.equal(init?.method ?? "GET", "GET");
    await log({ operation: "models" });
    const ids = ["gpt-6.1-terra", "gpt-6.1-sol", "gpt-4o-mini"];
    if (mode === "catalog-updated") ids.push("gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra");
    return json({ object: "list", data: ids.map((id) => ({ id, object: "model", created: 1, owned_by: "openai" })) });
  }
  const body = JSON.parse(init.body);
  assert(Object.hasOwn(EFFORTS, body.model), "Only qualified models are sent.");
  if (body.reasoning) assert(EFFORTS[body.model].includes(body.reasoning.effort), "The effort is one the model accepts.");
  const parts = body.input.flatMap((entry) => (Array.isArray(entry.content) ? entry.content : []));
  const pdf = parts.find((part) => part.type === "input_file");
  const assistant = mode === "assistant" && body.input.some((entry) => entry.role === "user" && entry.content === "LAB05 Quelle page est ouverte ?");
  if (url.pathname === "/v1/responses/input_tokens") {
    // The count carries what the model will read, not the generation's settings.
    assert(!("max_output_tokens" in body) && !("store" in body), "A count is not a generation.");
    await log({ operation: "count", model: body.model, inputKind: pdf ? "pdf" : "none" });
    return json({ object: "response.input_tokens", input_tokens: assistant ? 10_000 : COUNTED_INPUT_TOKENS });
  }
  assert.equal(url.pathname, "/v1/responses");
  assert.equal(body.store, false, "Responses must not be stored at the provider.");
  assert.equal(body.service_tier, "default", "The Standard tier is pinned: the price table is Standard.");
  assert.deepEqual(body.prompt_cache_options, { mode: "explicit" }, "No prompt cache write is asked for.");
  assert(Number.isInteger(body.max_output_tokens) && body.max_output_tokens > 0 && body.max_output_tokens <= 64_000, "The output is bounded.");
  if (assistant) {
    assert.equal(body.stream, true);
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
    await log({ operation: "assistant", model: body.model, reasoningEffort: body.reasoning?.effort, maxOutputTokens: body.max_output_tokens });
    const events = [
      { type: "response.output_text.delta", delta: "Vous êtes sur l’accueil de MergeOne." },
      { type: "response.completed", response: { status: "completed", model: body.model, service_tier: "default",
        usage: { input_tokens: 10_000, output_tokens: 32, total_tokens: 10_032 }, output: [] } },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  assert(!body.stream, "Only the scripted assistant question may stream.");
  const format = body.text?.format?.type;
  // The manifest of a reading against the list of items: the line after « MANIFESTE » in its prompt.
  const prompt = String(parts.find((part) => part.type === "input_text")?.text ?? "");
  const lines = prompt.split("\n");
  const manifest = pdf && lines.includes("MANIFESTE") ? JSON.parse(lines[lines.indexOf("MANIFESTE") + 1]) : null;
  await log({ operation: "responses", model: body.model, reasoningEffort: body.reasoning?.effort ?? null,
    inputKind: isControlPrompt(prompt) ? "control" : pdf ? "pdf" : "none", format, store: body.store, maxOutputTokens: body.max_output_tokens, serviceTier: body.service_tier, echo: mode === "echo",
    ...(manifest && { askedItems: manifest.requested_posts.length }) });
  const echo = mode === "echo";
  let text;
  if (manifest) {
    assert(pdf.file_data.startsWith("data:application/pdf;base64,JVBER"), "The plan reaches OpenAI inline.");
    const owned = manifest.page_scope.owned_pages;
    const alone = manifest.requested_posts.length === 1;
    text = JSON.stringify({ schema_version: manifest.schema_version, prompt_version: manifest.prompt_version, chunk_id: manifest.chunk_id,
      responses: manifest.requested_posts.map((post) => alone
        ? { post_id: post.post_id, outcome: "measured", searched_pages: owned, reason_code: null, reason_text: null,
          observations: [{ page: owned[0], quantity: 2, unit: "u", evidence: `Reperes fictifs page ${owned[0]}`, method: "symbol_count",
            confidence: 0.9, measurement_basis: null, counts_as: "distinct", basis_as_requested: false }] }
        : { post_id: post.post_id, outcome: "not_found", searched_pages: owned, reason_code: "NO_INDICATION",
          reason_text: "Aucun indice sur les pages lues.", observations: [] }),
      unreadable_pages: [], unlisted_findings: [], warnings: [] });
  } else if (isControlPrompt(prompt)) {
    const counted = { "Tuyauterie cuivre DN20": 12.5, "Vanne isolement DN20": 4 };
    text = JSON.stringify(await agreeingControl(pdf.file_data.split(",")[1], prompt, ({ designation }) => counted[designation]));
  } else if (pdf) {
    assert(pdf.file_data.startsWith("data:application/pdf;base64,JVBER"), "The plan reaches OpenAI inline.");
    assert.equal(format, "json_object");
    text = JSON.stringify({ items: [
      { designation: echo ? `Tuyauterie cuivre DN20 ${sentKey}` : "Tuyauterie cuivre DN20", quantity: 12.5, unit: "m", source_page: 1, confidence: 0.99,
        evidence: echo ? `Bearer ${sentKey}` : "Cotes 5,00 m et 7,50 m" },
      { designation: "Vanne isolement DN20", quantity: 4, unit: "u", source_page: 1, confidence: 0.99, evidence: "Reperes V1 a V4" },
    ], warnings: [], confidence: 0.99, metadata: { level: "C", prompt_version: "takeoff-c-v2", file_type: "pdf", schema_version: "v1" } });
    // The first echo is written with a JSON escape (\u0073 for « s »): only a decoded value reveals it.
    if (echo) text = text.replace(sentKey, `\\u0073${sentKey.slice(1)}`);
  } else {
    assert.deepEqual(body.text.format, { type: "json_schema", name: "mergeone_model_test", strict: true, schema: body.text.format.schema });
    text = JSON.stringify({ connexion: "ok" });
  }
  return json({ id: "resp_army", object: "response", status: "completed", model: echo ? sentKey : `${body.model}-2026-10-01`, service_tier: "default",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] }],
    usage: { input_tokens: 2_400, input_tokens_details: { cached_tokens: 400, cache_write_tokens: 0,
      cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 0 } }, output_tokens: 300,
      output_tokens_details: { reasoning_tokens: 120 }, total_tokens: 2_700 } }, 200, echo ? sentKey : "req_army_api_key");
};
