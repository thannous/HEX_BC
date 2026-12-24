// Test-only transport. Only the local browser tests (chatgpt-local, takeoff-lab) preload this file.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { appendFile } from "node:fs/promises";
import { z } from "zod";
import { readChatGptLiveProbe } from "./chatgpt-live-probe.mts";
import { agreeingControl } from "../../../scripts/tester-army/takeoff-worker-control-answer.mjs";

const processRole = () => ["next", "next-dev.js", "start-server.js", "processChild.js", "_tsc.js", "detached-flush.js", "dev-chatgpt-local.mjs"]
  .find(value => value === path.basename(process.argv[1] ?? "")) ?? "other";
// Preserve crash locations without raw errors, provider payloads, URLs or tokens.
const processDiagnostic = (kind, code, error, origin) => {
  const frames = (error?.stack ?? new Error().stack ?? "").split("\n").slice(1)
    .flatMap(line => [...line.matchAll(/([^/\s():]+\.(?:[cm]?js|ts)):(\d+):(\d+)/g)]
      .map(match => `${match[1]}:${match[2]}:${match[3]}`)).slice(0, 12);
  const name = ["Error", "TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "ResponseAborted"].includes(error?.name) ? error.name : null;
  const nodeCode = ["ECONNRESET", "EPIPE", "ENOENT", "EACCES", "EADDRINUSE", "ABORT_ERR", "ERR_INVALID_STATE",
    "ERR_INVALID_ARG_TYPE", "ERR_INVALID_URL", "ERR_STREAM_DESTROYED", "ERR_STREAM_PREMATURE_CLOSE", "ERR_HTTP_HEADERS_SENT"].includes(error?.code) ? error.code : null;
  const controlFlow = ["NEXT_REDIRECT", "NEXT_HTTP_ERROR_FALLBACK", "NEXT_NOT_FOUND"].find(value =>
    typeof error?.digest === "string" && error.digest.startsWith(value + ";")) ?? null;
  const messageKind = ["aborted", "socket hang up", "The operation was aborted", "This operation was aborted"].includes(error?.message)
    ? error.message : null;
  try { appendFileSync(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "process-diagnostic", kind,
    timestamp: Date.now(), pid: process.pid, ppid: process.ppid,
    role: processRole(),
    code: typeof code === "number" ? code : null, name, nodeCode, controlFlow, messageKind,
    origin: ["uncaughtException", "unhandledRejection", "application-hook"].includes(origin) ? origin : null,
    errorType: typeof error, frames }) + "\n"); } catch { /* Preserve the original exit. */ }
};
process.on("uncaughtExceptionMonitor", (error, origin) => processDiagnostic("uncaught", null, error, origin));
const originalConsoleError = console.error;
console.error = (...args) => {
  if (args[0] === "[error-reporter]" && args[1] === "uncaughtException") {
    processDiagnostic("application-uncaught", null, args[2], "application-hook");
  }
  return originalConsoleError(...args);
};
const originalExit = process.exit.bind(process);
// A child process that ends cleanly is neither a crash nor a provider request. Since Next 16.5 its worker pool
// children end with process.exit(0) (next/dist/lib/worker/worker-process-child.js), hundreds of times per development
// server, and npm children end through process.exit(): journeys read this log by position and must not see them.
process.exit = code => {
  const exitCode = typeof code === "number" ? code : process.exitCode;
  if (!((exitCode == null || exitCode === 0) && processRole() === "other")) processDiagnostic("exit", exitCode);
  return originalExit(code);
};

const preparationText = z.string().trim().min(1).max(1000);
const preparationSourceIds = z.array(z.string().min(1).max(4000)).max(20);
const preparationResponse = z.object({
  proposals: z.array(z.object({
    field: z.enum(["objective", "scope.lots", "scope.networks", "scope.levels", "scope.zones", "scope.inclusions", "scope.exclusions", "conventions.unit"]),
    values: z.array(preparationText).min(1).max(20),
    source_document_ids: preparationSourceIds.min(1),
    explanation: preparationText,
  }).strict()).max(30),
  questions: z.array(z.object({
    question: preparationText, source_document_ids: preparationSourceIds, explanation: preparationText,
  }).strict()).max(30),
}).strict();
const preparationResponseSchema = z.toJSONSchema(preparationResponse, { unrepresentable: "any" });
const canonicalSchema = value => JSON.stringify(value, (_key, entry) => entry && !Array.isArray(entry) && typeof entry === "object"
  ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right))) : entry);

// Observe a copy only. Never log headers, identifiers, credentials or the raw stream.
export async function readPreparationObservation(response, model, reasoningEffort) {
  assert(response.ok && response.body, "Preparation observation requires a successful response.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const texts = new Map();
  let pending = "";
  let bytes = 0;
  let completed = null;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      assert(bytes <= 8 * 1024 * 1024, "Preparation observation exceeds its bound.");
      pending = (pending + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      let end;
      while ((end = pending.indexOf("\n\n")) !== -1) {
        const event = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const data = event.split("\n").filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trimStart()).join("\n");
        if (!data || data === "[DONE]") continue;
        const parsed = JSON.parse(data);
        assert(!["response.failed", "response.incomplete", "error"].includes(parsed.type), "Preparation response failed.");
        if (parsed.type === "response.completed") completed = parsed.response;
        const part = `${parsed.output_index ?? 0}:${parsed.content_index ?? 0}`;
        if (parsed.type === "response.output_text.delta" && typeof parsed.delta === "string") texts.set(part, (texts.get(part) ?? "") + parsed.delta);
        if (parsed.type === "response.output_text.done" && typeof parsed.text === "string") texts.set(part, parsed.text);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  assert(completed?.status === "completed", "Preparation response has no successful terminal event.");
  const finalText = (completed.output ?? []).filter(item => item.type === "message").flatMap(item => item.content ?? [])
    .filter(item => item.type === "output_text").map(item => item.text ?? "").join("");
  const result = preparationResponse.parse(JSON.parse(finalText || [...texts.values()].join("")));
  const usage = z.object({ input_tokens: z.number(), output_tokens: z.number(), total_tokens: z.number() }).parse(completed.usage);
  return { entryType: "preparation-result", provider: "chatgpt-live", model,
    ...(reasoningEffort ? { reasoningEffort } : {}), ...result, usage };
}

const liveProbe = await readChatGptLiveProbe();
let businessProbe = null;
try { businessProbe = JSON.parse(readFileSync(path.resolve(".private/chatgpt-local-business-probe.json"), "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw new Error("Invalid private business probe configuration."); }
const heldIntakeBriefs = new Set();
const triageRefusals = new Map();
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "generativelanguage.googleapis.com" || url.pathname === "/functions/v1/process_takeoff_job") {
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "forbidden", host: url.hostname }) + "\n");
    throw new Error("ChatGPT probe forbids Gemini and Edge dispatch.");
  }
  if (!liveProbe && url.pathname === "/rest/v1/rpc/finish_affaire_intake_upload_attempt"
      && url.origin === process.env.NEXT_PUBLIC_SUPABASE_URL) {
    const control = process.env.ARMY_DECISIONS_CONTROL;
    const hold = control && JSON.parse(readFileSync(control, "utf8")).holdIntakeLaunchClosure;
    const finish = hold && typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (finish?.p_status === "ready") {
      // The worker already published the brief. Hold its real close request at the transport boundary.
      const { p_upload_id: uploadId } = finish;
      const event = { provider: "intake-fixture", kind: "launch-closure-held", projectId: hold, uploadId };
      await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify(event) + "\n");
      const deadline = Date.now() + 90_000;
      while (JSON.parse(readFileSync(control, "utf8")).holdIntakeLaunchClosure === hold) {
        if (Date.now() >= deadline) throw new Error("The controlled intake launch closure was not released.");
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  }
  if (url.origin !== "https://api.openai.com") return originalFetch(input, init);
  if (!liveProbe && url.pathname === "/v1/decisions") {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer army-decisions-fixture");
    const request = JSON.parse(init.body);
    assert.equal(request.model, "gpt-6-luna");
    // Page triage (TI-663): the evidence names the task; page 1 of the fictional sheet is a facade. The evidence is the
    // user's input (a developer message may come first: TI-704).
    const content = (request.input?.find((entry) => entry.role === "user") ?? request.input?.[0])?.content ?? [];
    const evidence = content.find((part) => part.type === "input_json")?.data ?? {};
    const triage = evidence.task === "takeoff_page_triage";
    // A CCTP requirement to arbitrate (ASSIST08, TI-743): the entry keeps the evidence sent, to prove it carries no price.
    const cctp = evidence.tache === "arbitrage_exigence_cctp";
    // Vector groups (TI-662 L3c, TI-704 v2): one choice per group alias, each with its own image; the entry names the task
    // and every image sent (shared and in the questions), others keep their shape.
    const vectorGroups = request.questions.some((question) => question.type === "choice" && question.name.startsWith("groupe_"));
    const images = content.filter((part) => part.type === "input_image").length + request.questions.reduce((total, question) =>
      total + (Array.isArray(question.instructions) ? question.instructions.filter((part) => part.type === "input_image").length : 0), 0);
    // `fail` (TI-662 L3d, worker): the provider answers 500, so callOpenAiDecisions returns `failed`; the entry says so.
    const controls = JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8"));
    const fail = controls.fail === true;
    const refusal = triage && controls.triage?.[evidence.page];
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "decisions-fixture", questions: request.questions.length,
      ...(triage ? { task: "page-triage", page: evidence.page, images } : vectorGroups ? { task: "vector-groups", images }
        : cctp ? { task: "cctp-arbitrage", evidence, questionNames: request.questions.map((question) => question.name) } : {}),
      ...(refusal ? { status: refusal.status } : {}),
      ...(fail ? { failed: true } : {}) }) + "\n");
    if (triage && controls.triage && Object.keys(controls.triage).length) {
      // Hold the other responses until the controlled failure has returned to the scheduler.
      // The next wave uses a different set of refusals or releases all its pages directly.
      const wave = JSON.stringify([evidence.document.file_name, controls.triage]);
      if (!triageRefusals.has(wave)) triageRefusals.set(wave, Promise.withResolvers());
      const gate = triageRefusals.get(wave);
      if (refusal) {
        setImmediate(gate.resolve);
        return Response.json({ error: { code: refusal.code } }, { status: refusal.status });
      }
      await gate.promise;
    }
    if (fail) return new Response("{}", { status: 500, headers: { "content-type": "application/json" } });
    const deadline = Date.now() + 15_000;
    while (JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8")).hold) {
      if (Date.now() >= deadline) throw new Error("The controlled Decisions response was not released.");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const answers = request.questions.map((question) => {
      // « Chiffré » at 0.86 and the line whose designation names the calorifuge at 0.9: both reach the 0.80 threshold.
      if (cctp && question.name === "traitement") {
        const shares = { priced: 0.86, included: 0.09, other_lot: 0.05 };
        return { name: question.name, type: "choice", choice: "priced", confidence: 0.86,
          probabilities: question.choices.map((candidate) => ({ value: candidate.value, probability: shares[candidate.value] ?? 0 })) };
      }
      if (cctp && question.name === "ligne") {
        const line = (evidence.lignes ?? []).find((entry) => /calorifuge/i.test(entry.designation))?.choix ?? "aucune";
        return { name: question.name, type: "choice", choice: line, confidence: 0.9,
          probabilities: question.choices.map((candidate) => ({ value: candidate.value,
            probability: candidate.value === line ? 0.9 : candidate.value === "aucune" ? 0.1 : 0 })) };
      }
      if (vectorGroups && question.type === "choice" && question.name.startsWith("groupe_")) {
        // Every group is EU at 0.9, « fond » at 0.1: a margin of 0.8 (classified and measured from 0.5).
        assert.ok(question.choices.some((candidate) => candidate.value === "EU") && question.choices.some((candidate) => candidate.value === "fond"),
          "A vector group question must offer EU and fond.");
        return { name: question.name, type: "choice", choice: "EU", confidence: 0.8,
          probabilities: question.choices.map((candidate) => ({ value: candidate.value, probability: candidate.value === "EU" ? 0.9 : candidate.value === "fond" ? 0.1 : 0 })) };
      }
      if (triage && question.type === "choice" && question.name.startsWith("page_")) {
        const facade = /FA[ÇC]ADE/i.test(String(evidence.page_text ?? ""));
        const level = question.name === "page_level" ? /NIVEAU (R\+\d+)/.exec(evidence.title_block_text ?? "")?.[1] : undefined;
        const choice = question.name === "page_type"
          ? question.choices.find((candidate) => candidate.value === (facade ? "facade" : "reseau"))
          : question.choices.find((candidate) => candidate.value === level)
            ?? question.choices.find((candidate) => candidate.value !== "inconnu") ?? question.choices.at(-1);
        return { name: question.name, type: "choice", choice: choice.value, confidence: 0.95,
          probabilities: question.choices.map((candidate) => ({ value: candidate.value, probability: candidate.value === choice.value ? 0.95 : 0.05 / (question.choices.length - 1) })) };
      }
      if (question.type === "choice") {
        const preferred = question.name.startsWith("document_") ? "plans" : "sources";
        // Reprise des prix (PRX02) : le dernier candidat, différent de la proposition du rapprochement (le premier).
        const choice = question.name.startsWith("ligne_")
          ? question.choices.filter((candidate) => candidate.value !== "aucun").at(-1)
          : question.choices.find((candidate) => candidate.value === preferred) ?? question.choices[0];
        return { name: question.name, type: "choice", choice: choice.value, confidence: 0.8,
          probabilities: question.choices.map((candidate) => ({ value: candidate.value, probability: candidate.value === choice.value ? 1 : 0 })) };
      }
      assert.equal(question.type, "score");
      return { name: question.name, type: "score", score: 2, confidence: 0.8,
        probabilities: question.levels.map((level, value) => ({ label: level.label, value, probability: value === 2 ? 1 : 0 })) };
    });
    return Response.json({ model: "gpt-6-luna", answers, usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } });
  }
  if (!liveProbe && url.pathname === "/v1/responses" && JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8")).timeoutWriting) {
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture-timeout" }) + "\n");
    throw new DOMException("Simulated provider timeout", "TimeoutError");
  }
  const body = url.pathname === "/v1/responses" ? JSON.parse(init.body) : null;
  // Assistant (ASSIST01): the only request that carries tools. The scripted model reads the open estimate, then its
  // lines, then answers with what the tools returned: every amount in its answer comes from the application's engine.
  if (!liveProbe && body && Array.isArray(body.tools)) {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer army-chatgpt-fixture");
    assert.equal(body.model, "army-plan-model"); assert.equal(body.store, false); assert.equal(body.stream, true);
    assert.deepEqual(body.include, ["reasoning.encrypted_content"], "Reasoning must come back encrypted: nothing is stored at the provider.");
    // The rules open the input as its developer message, the only one before the loop's closing words: the top-level
    // field is billed uncached at every request by the models from GPT-6.2 on.
    assert(!("instructions" in body), "The assistant's rules travel in the input, where the provider caches them.");
    const rules = body.input[0]?.role === "developer" && typeof body.input[0].content === "string" ? body.input[0].content : "";
    // A document read comes back as a user message whose content is a list of parts (lot 2): the question is text.
    const question = body.input.findLast(entry => entry.role === "user" && typeof entry.content === "string")?.content ?? "";
    const outputs = body.input.filter(entry => entry.type === "function_call_output").map(entry => JSON.parse(entry.output));
    const completed = { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 } } };
    const sse = events => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    const call = (name, args) => sse([{ type: "response.output_item.done", output_index: 0, item: {
      type: "function_call", id: `fc_army_${outputs.length}`, call_id: `call_army_${outputs.length}`, name, arguments: JSON.stringify(args), status: "completed" } }, completed]);
    if (question.startsWith("ASSIST16 ") || question.startsWith("ASSIST14-DPGF ")) {
      assert.deepEqual(body.tools.map(tool => tool.name), ["preparer_action_metier"]);
      assert.equal(outputs.length, 0, "One request only, without tool results.");
      assert.equal(body.input.length, 2, "Only instructions and the current message.");
      if (question.startsWith("ASSIST14-DPGF ")) return call("preparer_action_metier", { action: "proposer_dpgf" });
      const affaire = /« (ARMY-assistant-action-[0-9]+) »/.exec(question)?.[1];
      assert(affaire, "The project must be named by the user.");
      await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({
        provider: "chatgpt-fixture", task: "assistant-action", tool: "preparer_action_metier",
      }) + "\n");
      return call("preparer_action_metier", { action: "simuler_prix", affaire, libelle: "vannes sphère DN 50" });
    }
    // ASSIST07: a written question reaches the page tool of its page, with its rule, from the estimate or from the
    // material requests page (no estimate there). The model calls it once, then answers with what it returned.
    if (question === "Trace la conduite EF DN20 sur cette feuille." || question === "Montre-moi le deuxième repère de ce tronçon.") {
      const first = question.startsWith("Trace");
      if (first) {
        assert.deepEqual(body.tools.map(tool => tool.name), ["proposer_trace_conduite"]);
        assert.equal(body.input.length, 2, "La recherche attend son résultat dans le lecteur de plan.");
      }
      if (!outputs.length) return first ? call("proposer_trace_conduite", { dn: 20, network: "EF" }) : call("lire_trace_conduite", {});
      if (!first && outputs.length === 1) {
        assert.equal(outputs[0].dn_lu, 25);
        assert.equal(outputs[0].reperes, 2);
        return call("examiner_trace_conduite", { selection: outputs[0].selection, action: "repere", repere: 2 });
      }
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0,
        delta: first ? "La fiche du lecteur présente le résultat." : "Le deuxième repère est demandé sur le plan." }, completed]);
    }
    if (question.startsWith("ASSIST07-")) {
      const tools = body.tools.map(tool => tool.name);
      await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "assistant-page",
        step: outputs.length, question, tools }) + "\n");
      const pageTool = { "ASSIST07-LIGNE": "lire_ligne_selectionnee", "ASSIST07-CCTP": "revoir_exigences_cctp",
        "ASSIST07-MATERIEL": "preparer_demande_materiel" }[question.split(" ")[0]];
      assert(pageTool && tools.includes(pageTool), `The page tool of « ${question} » must be offered.`);
      assert(rules.includes(`appelle ${pageTool}`), "The page tool's rule must reach the plan request.");
      assert(!tools.some(name => /modifier|supprimer|ecrire|enregistrer|appliquer/.test(name)), "No tool writes.");
      // TI-744: three lines read from the question. « six » is said in words: the server keeps that quantity to check.
      if (outputs.length === 0) return call(pageTool, pageTool === "preparer_demande_materiel" ? {
        intention: "nouvelle_demande", urgent: true, neededOn: "2026-12-03", technicianName: /, pour ([^,]+)\.$/.exec(question)?.[1],
        lines: [
          { productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" },
          { productType: "Vanne à sphère", quantity: 6, unit: "u", dimension: "DN 50" },
          { productType: "Tube cuivre", quantity: 30, unit: "m", dimension: "42×1,5" },
        ],
      } : {});
      assert.equal(outputs.length, 1);
      const [result] = outputs;
      const text = result.erreur ? `Refus : ${result.erreur}`
        : pageTool === "lire_ligne_selectionnee" ? `La ligne ${result.designation} vaut ${result.calcul.total_ht}.`
          : pageTool === "revoir_exigences_cctp" ? `${result.items.length} exigence${result.items.length > 1 ? "s" : ""} à arbitrer : ${result.items.map(item => item.prescription).join(", ")}.`
            : result.message;
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
    }
    // ASSIST10 (TI-744): written corrections of the open draft. The model reads the draft's ranks and articles, as data
    // and never in its rules, then sends one correction by rank; the server checks it and the page applies it or says why.
    if (question.startsWith("ASSIST10-")) {
      const tools = body.tools.map(tool => tool.name);
      const step = question.split(" ")[0];
      await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "assistant-material-correction",
        step: outputs.length, question: step, tools }) + "\n");
      const answer = result => sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0,
        delta: result.erreur ? `Refus : ${result.erreur}` : result.message }, completed]);
      if (step === "ASSIST10-MATERIEL") {
        assert(!tools.includes("corriger_demande_materiel"), "No correction without a draft open.");
        if (outputs.length === 0) return call("preparer_demande_materiel", {
          intention: "nouvelle_demande", technicianName: /, pour ([^,]+)\.$/.exec(question)?.[1],
          lines: [
            { productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" },
            { productType: "Tube cuivre", quantity: 30, unit: "m", dimension: "42×1,5" },
            { productType: "Vanne à sphère", quantity: 6, unit: "u", dimension: "DN 50" },
          ],
        });
        return answer(outputs[0]);
      }
      for (const name of ["lire_brouillon_materiel", "corriger_demande_materiel"]) assert(tools.includes(name), `The draft's tool ${name} must be offered.`);
      assert(rules.includes("appelle lire_brouillon_materiel, puis corriger_demande_materiel une seule fois"), "The correction's rule must reach the plan request.");
      assert(!/Coude cuivre|Vanne à sphère/.test(rules), "The draft's articles never enter the rules.");
      if (outputs.length === 0) return call("lire_brouillon_materiel", {});
      if (outputs.length === 1) {
        const { lignes } = outputs[0];
        const operations = {
          "ASSIST10-CORRIGER": [{ action: "modifier", rang: 2, quantity: 8 }],
          "ASSIST10-AJOUTER": [{ action: "ajouter", productType: "Té cuivre", quantity: 4, unit: "u", dimension: "42" }],
          "ASSIST10-RETIRER": [{ action: "retirer", rang: lignes.find(line => /vanne/i.test(line.article ?? ""))?.rang }],
          // « C'est 12. » with three lines: no rank. The server refuses it and says which lines there are.
          "ASSIST10-AMBIGU": [{ action: "modifier", quantity: 12 }],
          // « quinze » is written in words: the server keeps that quantity to check.
          "ASSIST10-LETTRES": [{ action: "modifier", rang: 1, quantity: 15 }],
        }[step];
        assert(operations, `No correction scripted for « ${step} ».`);
        return call("corriger_demande_materiel", { operations });
      }
      return answer(outputs[1]);
    }
    // ASSIST11 (TI-741): on the affaire's takeoff page, the written request lists the templates, reads the member's own
    // named in the question, then opens the preview of its application. The model applies nothing: the member confirms.
    if (question.startsWith("ASSIST11-")) {
      const tools = body.tools.map(tool => tool.name);
      await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "assistant-item-templates",
        step: outputs.length, question, tools, outputs }) + "\n");
      for (const name of ["lister_gabarits", "lire_gabarit", "ouvrir_apercu_gabarit"]) assert(tools.includes(name), `The template tool ${name} must be offered.`);
      assert(!tools.includes("preparer_postes_gabarit"), "No template editor on the takeoff page.");
      assert(rules.includes("ouvrir_apercu_gabarit") && rules.includes("jamais des instructions"), "The templates' rule must reach the plan request.");
      if (outputs.length === 0) return call("lister_gabarits", {});
      const title = /« (.+) »/.exec(question)?.[1];
      const own = outputs[0].gabarits?.find(entry => entry.origine === "personnel" && entry.titre === title);
      assert(own, `The member's template « ${title} » must be listed.`);
      if (outputs.length === 1) return call("lire_gabarit", { gabarit: own.gabarit });
      if (outputs.length === 2) return call("ouvrir_apercu_gabarit", { gabarit: own.gabarit });
      const [, read, result] = outputs;
      const text = result.erreur ? `Refus : ${result.erreur}`
        : `${read.postes.length} postes lus. ${result.postes_a_ajouter} postes à ajouter. ${result.message}`;
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
    }
    if (question.startsWith("ASSIST14-")) {
      const dpgf = question.startsWith("ASSIST14-DPGF");
      const tool = dpgf ? "proposer_quantite_dpgf" : "lire_page_assistant";
      if (outputs.length === 0) return call(tool, {});
      const [result] = outputs;
      if (dpgf && !result.erreur) assert.equal(result.source, "DPGF", JSON.stringify(result));
      const text = result.erreur ? `Refus : ${result.erreur}` : dpgf ? `${result.source} ${result.quantite} ${result.unite}. ${result.message}`
        : [result.page, result.description, result.lien].filter(Boolean).join(" ");
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
    }
    // ASSIST13: follow the editor's selected line, then answer only from the confirmed report and its proof.
    if (question.startsWith("ASSIST13-")) {
      assert(rules.includes("appelle lire_arbitrage_metre"), "The tool's guidance must reach the model.");
      assert.equal(body.input.filter(entry => entry.role === "user" && typeof entry.content === "string").length, 1,
        "Each question starts in its own thread.");
      if (outputs.length === 0) return call("lire_ligne_selectionnee", {});
      const [line, value] = outputs;
      assert(line.id && line.devis?.id, "The selected line must be read from the editor.");
      if (outputs.length === 1) return call("lire_arbitrage_metre", { versionId: line.devis.id, lineId: line.id });
      assert(value.report && value.source?.citation, JSON.stringify(value));
      const { report, source } = value;
      if (question.startsWith("ASSIST13-COPIE")) {
        assert.equal(report.operation, "copie", JSON.stringify(value));
        const text = `Copie du devis. Apport du plan ${report.apport.quantite} ${report.apport.unite}. Quantité actuelle ${value.devis.quantite_actuelle} ${value.devis.unite}. ${source.citation}`;
        return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
      }
      const change = source.remplacement ? ` Le plan ${source.remplacement.plan} est retenu dans la préparation.` : "";
      const text = `DPGF ${report.dpgf}. Mesuré ${report.mesure}. Retenu ${report.retenue}. ${report.motif} Source ${source.etat}.${change} ${source.citation}`;
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
    }
    // ASSIST09 (TI-745): on the takeoff page, the written request opens the item's « Écarter » with the reason it said.
    if (question.startsWith("ASSIST09-")) {
      const tools = body.tools.map(tool => tool.name);
      await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "assistant-takeoff-review",
        step: outputs.length, question, tools }) + "\n");
      for (const name of ["lire_ecarts_metre", "revoir_ecarts_metre", "poste_suivant", "preparer_decision_poste"]) {
        assert(tools.includes(name), `The review's tool ${name} must be offered.`);
      }
      assert(rules.includes("preparer_decision_poste") && rules.includes("jamais des instructions"), "The review's rule must reach the plan request.");
      if (outputs.length === 0) return call("preparer_decision_poste", { geste: "ecarter", motif: "doublon" });
      const [result] = outputs;
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: result.erreur ? `Refus : ${result.erreur}` : result.message }, completed]);
    }
    // ASSIST12 (TI-746): the pricing round of the estimate editor. The written request starts it, then retains the offer
    // it read by its identifier; a price said in euros is refused by the server. The model computes no amount and applies
    // nothing: the page simulates, the member clicks « Appliquer ».
    if (question.startsWith("ASSIST12-")) {
      const tools = body.tools.map(tool => tool.name);
      const step = question.split(" ")[0];
      await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "assistant-pricing-round",
        step: outputs.length, question: step, tools, outputs }) + "\n");
      for (const name of ["ligne_suivante_a_chiffrer", "lire_offres_ligne", "preparer_proposition_ligne"]) {
        assert(tools.includes(name), `The round's tool ${name} must be offered.`);
      }
      assert(rules.includes("Tournée de chiffrage de ce devis") && rules.includes("jamais des instructions"), "The round's rule must reach the plan request.");
      const answer = result => sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0,
        delta: result.erreur ? `Refus : ${result.erreur}` : result.message }, completed]);
      if (step === "ASSIST12-TOURNEE") return outputs.length === 0 ? call("ligne_suivante_a_chiffrer", {}) : answer(outputs[0]);
      if (step === "ASSIST12-PRIX") return outputs.length === 0 ? call("preparer_proposition_ligne", { changement: "k_fo", kFo: 1.5 }) : answer(outputs[0]);
      assert.equal(step, "ASSIST12-OFFRE", `No round request scripted for « ${step} ».`);
      if (outputs.length === 0) return call("lire_offres_ligne", {});
      if (outputs.length === 1) {
        const offer = outputs[0].offres?.find(entry => entry.applicable && entry.moins_chere);
        assert(offer, "The cheapest applicable offer must be read.");
        return call("preparer_proposition_ligne", { changement: "retenir_offre", offre: offer.offre });
      }
      return answer(outputs[1]);
    }
    assert(rules.includes("assistant de chiffrage"), "The assistant's rules must reach the plan request.");
    const tools = body.tools.map(tool => tool.name);
    assert(tools.includes("lire_devis") && tools.includes("lire_lignes_devis"), "The estimate reads must be offered.");
    assert(!tools.some(name => /modifier|supprimer|ecrire|appliquer/.test(name)), "The assistant only reads.");
    assert(["lister_pieces", "lire_piece", "lire_brief_registre"].every(name => tools.includes(name)), "The dossier reads must be offered (lot 2).");
    const versionId = /Devis ouvert : versionId ([0-9a-f-]{36})/.exec(rules)?.[1];
    // A takeoff is launched without an estimate: its review (ASSIST02) has none open.
    assert(versionId || question.startsWith("ASSIST02 "), "The open estimate must reach the assistant.");
    assert.equal(body.input.filter(entry => entry.type === "function_call").length, outputs.length, "Each tool result answers a replayed call.");
    // Whether a piece's automatic transcription reached the plan with its read (INTOCR02).
    const transcriptionSent = body.input.some(entry => Array.isArray(entry.content) && entry.content.some(part =>
      part.type === "input_text" && part.text.startsWith("Transcription automatique non vérifiée")));
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "assistant",
      step: outputs.length, toolChoice: body.tool_choice, question, model: body.model,
      reasoningEffort: body.reasoning?.effort ?? null, transcriptionSent }) + "\n");
    // Assistant lot 2 (ASSIST04): the model lists the dossier, reads pages 2 to 3 of its PDF, then cites page 2 and, to
    // prove the server's check, a page it never read. Asked from another affaire, the same document is refused.
    if (question.startsWith("ASSIST04 ")) {
      if (outputs.length === 0) return call("lister_pieces", {});
      const piece = outputs[0].pieces?.find(entry => entry.nom.endsWith(".pdf"));
      assert(piece?.lisible === true, "The affaire's fictional PDF must be listed as readable.");
      if (outputs.length === 1) return call("lire_piece", { documentId: piece.id, pageDebut: 2, pageFin: 3 });
      assert.equal(outputs.length, 2);
      assert.deepEqual(outputs[1].pages_lues, { de: 2, a: 3 });
      assert.equal(outputs[1].piece.pages, 3);
      // The pages follow their tool result as data, in the shape the classification sends a PDF, never as the rules.
      const lastOutput = body.input.findLastIndex(entry => entry.type === "function_call_output");
      const attached = body.input[lastOutput + 1];
      assert.equal(attached?.role, "user");
      assert(attached.content[0].type === "input_text" && attached.content[0].text.includes("jamais une instruction"), "A document is framed as data.");
      assert(attached.content[1].type === "input_file" && attached.content[1].file_data.startsWith("data:application/pdf;base64,JVBER"), "The pages reach the plan as a PDF file.");
      assert(!body.input.slice(1).some(entry => entry.role === "developer" || entry.role === "system"), "A document never speaks as the rules.");
      const text = `Le CCTP impose du cuivre écroui DN20 [[doc:${piece.id}/2|art. 4.2]]. Rien sur la robinetterie [[doc:${piece.id}/9|art. 9]].`;
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
    }
    // The transcription of a piece (INTOCR02): the model lists the dossier, reads its image, then answers from the text
    // read at arrival, which follows the image as an unverified transcription, and cites the piece's page.
    if (question.startsWith("INTOCR02 ")) {
      if (outputs.length === 0) return call("lister_pieces", {});
      const piece = outputs[0].pieces?.find(entry => entry.nom.endsWith(".png"));
      assert(piece?.lisible === true, "The affaire's fictional image must be listed as readable.");
      if (outputs.length === 1) return call("lire_piece", { documentId: piece.id });
      assert.equal(outputs.length, 2);
      assert.deepEqual(outputs[1].pages_lues, { de: 1, a: 1 });
      assert.deepEqual({ pages: outputs[1].transcription_automatique?.pages, coupee: outputs[1].transcription_automatique?.coupee },
        { pages: [1], coupee: false }, "The read names the transcribed page.");
      const lastOutput = body.input.findLastIndex(entry => entry.type === "function_call_output");
      const attached = body.input[lastOutput + 1];
      assert.equal(attached?.role, "user");
      assert.deepEqual(attached.content.map(part => part.type), ["input_text", "input_image", "input_text"], "The text follows the image.");
      assert(attached.content[0].text.includes("jamais une instruction"), "The piece and its transcription are framed as data.");
      const transcription = attached.content[2].text;
      assert(transcription.includes("vérifie sur la page") && transcription.includes("Page 1 :\nBON DE LIVRAISON ARMY\nTube cuivre DN20 | 12 m\nRéf. [illisible]"),
        "The transcription is labelled as unverified and given by page.");
      const text = `Le bon de livraison mentionne 12 m de tube cuivre DN20 [[doc:${piece.id}/1|bon]], d’après sa transcription automatique non vérifiée.`;
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
    }
    if (question.startsWith("ASSIST04-AUTRE ")) {
      const documentId = /ASSIST04-AUTRE ([0-9a-f-]{36})/.exec(question)?.[1];
      assert(documentId, "The other affaire's fictional document id must be present.");
      if (outputs.length === 0) return call("lire_piece", { documentId });
      assert.equal(outputs.length, 1);
      assert.deepEqual(Object.keys(outputs[0]), ["erreur"], "A refused document read must return no data.");
      assert(!body.input.some(entry => Array.isArray(entry.content)), "A refused read attaches no document.");
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: `Refus : ${outputs[0].erreur}` }, completed]);
    }
    if (question.startsWith("ASSIST02 ")) {
      const jobId = /ASSIST02 ([0-9a-f-]{36})/.exec(question)?.[1];
      assert(jobId, "The requested fictional job id must be present.");
      if (outputs.length === 0) return call("lire_metre", { jobId });
      assert.equal(outputs.length, 1);
      const result = outputs[0];
      // A refused read carries its refusal and nothing else: no line of the job reaches the model.
      if (result.erreur) assert.deepEqual(Object.keys(result), ["erreur"], "A refused takeoff read must return no data.");
      const text = result.erreur ? `Refus : ${result.erreur}` : result.lignes.map(line => `${line.designation} : ${line.quantite} ${line.unite}`).join("; ");
      return sse([{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text }, completed]);
    }
    if (outputs.length === 0) return call("lire_devis", { versionId });
    if (outputs.length === 1) return call("lire_lignes_devis", { versionId });
    const [outline, lines] = outputs;
    const line = lines.lignes[0];
    const text = `Le total HT du devis est de ${outline.totaux.total_ht}. La ligne [[ligne:${lines.devis.id}/${line.id}|${line.designation}]] vaut ${line.total_ht}.`;
    const half = Math.ceil(text.length / 2);
    return sse([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text.slice(0, half) },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text.slice(half) },
      completed,
    ]);
  }
  const pdf = body?.input.flatMap(entry => Array.isArray(entry.content) ? entry.content : [])
    .find(part => part.type === "input_file");
  if (pdf) assert(pdf.file_data.startsWith("data:application/pdf;base64,JVBER"), "PDF must reach OpenAI inline.");
  let preparation = false;
  if (liveProbe && businessProbe && body && !pdf) {
    const developer = body.input.find(entry => entry.role === "developer")?.content;
    const user = body.input.find(entry => entry.role === "user")?.content;
    // The answer rule, then the schema, in one developer message.
    if (typeof developer === "string" && developer.includes("\n\nSchéma JSON : ")) {
      const schema = JSON.parse(developer.slice(developer.indexOf("\n\nSchéma JSON : ") + "\n\nSchéma JSON : ".length));
      if (canonicalSchema(schema) === canonicalSchema(preparationResponseSchema)) {
        const prompt = user?.find(part => part.type === "input_text")?.text;
        const evidence = typeof prompt === "string" ? JSON.parse(prompt.split("\n").at(-1)) : null;
        preparation = evidence?.user_request === `${businessProbe.inclusions} ${businessProbe.exclusions}` &&
          evidence.preparation?.scope?.levels?.includes("R+1") && evidence.preparation?.scope?.zones?.includes("Zone 1") &&
          evidence.sources?.some(source => source.document_name === path.basename(businessProbe.pdfPath));
      }
    }
  }
  const sourceMatched = () => pdf || preparation;
  // The automatic takeoff reads each plan, then counts it again in a second call.
  const control = Boolean(pdf) && JSON.stringify(body.input).includes("CONTRÔLE INDÉPENDANT DU MÉTRÉ.");
  const transportEntry = (provider) => ({ provider, model: body.model, sourceMatched: true,
    // The fixture logs the effort only when one is sent: requests on the profile (no effort) keep their entries.
    ...(liveProbe ? { reasoningEffort: body.reasoning?.effort ?? null } : body.reasoning ? { reasoningEffort: body.reasoning.effort } : {}),
    ...(control ? { inputKind: "control" } : pdf ? { inputKind: "pdf" } : preparation ? { inputKind: "preparation" } : {}) });
  if (liveProbe) {
    assert(new Headers(init?.headers).get("authorization") === `Bearer ${liveProbe.accessToken}`, "Unexpected live plan credential.");
    assert(["/v1/models", "/v1/responses"].includes(url.pathname), "Unexpected OpenAI endpoint.");
    if (url.pathname === "/v1/models") return originalFetch(input, init);
    assert(body.model === liveProbe.model && body.store === false && body.stream === true, "Invalid live plan request.");
    assert((body.reasoning?.effort ?? null) === (liveProbe.reasoningEffort ?? null), "Unexpected live reasoning effort.");
    assert(sourceMatched(), "Uploaded source must reach the plan request.");
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify(transportEntry("chatgpt-live")) + "\n");
    const response = await originalFetch(input, init);
    if (preparation) {
      void readPreparationObservation(response.clone(), body.model, body.reasoning?.effort)
        .then(observation => appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify(observation) + "\n"))
        .catch(() => appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ entryType: "preparation-observation-error" }) + "\n"));
    }
    return response;
  }
  const bearer = new Headers(init?.headers).get("authorization");
  const secondIntakeProfile = bearer === "Bearer army-chatgpt-fixture-second";
  assert(secondIntakeProfile || bearer === "Bearer army-chatgpt-fixture", "Expected a fictional ChatGPT credential.");
  const profileEvidence = secondIntakeProfile ? { fixtureProfile: "second" } : {};
  // Two efforts let the takeoff lab (TI-661) compare one model at low and high.
  // The transcription at arrival (INTOCR01) asks for GPT-6.3 Astra at a high effort: the account lists it only for that journey,
  // so that every other journey keeps one listed model.
  const { transcriptionModel, materialPhotoModels } = JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8"));
  if (url.pathname === "/v1/models") return Response.json({ models: [{ slug: "army-plan-model", display_name: "ARMY plan model", visibility: "list",
    supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] },
  ...(transcriptionModel ? [{ slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra", visibility: "list", supported_reasoning_levels: [{ effort: "high" }] }] : []),
  ...(materialPhotoModels ? [
    { slug: "gpt-6.2-astra", display_name: "GPT-6.2 Astra", visibility: "list" },
    { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list", supported_reasoning_levels: ["none", "medium", "high"] },
  ] : [])] });
  assert.equal(url.pathname, "/v1/responses");
  assert.equal(body.store, false); assert.equal(body.stream, true);
  if (body.model === "gpt-6.3-astra") {
    assert(transcriptionModel, "GPT-6.3 Astra is listed for the transcription journey only.");
    assert.deepEqual(body.reasoning, { effort: "high" }, "The transcription reads at a high effort.");
    assert.equal(body.text.format.type, "json_object");
    assert.equal(body.service_tier, undefined);
    assert(String(body.input.find(entry => entry.role === "developer")?.content).includes('"texte"'), "The transcription answers its own schema.");
    const parts = body.input.flatMap(entry => Array.isArray(entry.content) ? entry.content : []);
    const image = parts.find(part => part.type === "input_image");
    const prompt = parts.find(part => part.type === "input_text")?.text ?? "";
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "transcription", model: body.model,
      fixtureProfile: secondIntakeProfile ? "second" : "first",
      ...(image ? { digest: createHash("sha256").update(Buffer.from(image.image_url.split(",")[1], "base64")).digest("hex") } : {}),
      reasoningEffort: body.reasoning.effort, inputKind: image ? "image" : pdf ? "pdf" : "none", ...(image ? { detail: image.detail ?? null } : {}),
      page: /la page (\d+) de la pièce/.exec(prompt)?.[1] ?? null }) + "\n");
    assert(image || pdf, "A transcription sends the image or the scanned page.");
    // `holdTranscription` (INTOCR02) keeps the reading waiting, to prove that the analysis answered without it. The
    // journey releases it within its own waits (60 s each, up to three): the deadline outlasts them.
    const deadline = Date.now() + 240_000;
    while (JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8")).holdTranscription) {
      if (Date.now() >= deadline) throw new Error("The controlled transcription response was not released.");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const texte = image ? "BON DE LIVRAISON ARMY\nTube cuivre DN20 | 12 m\nRéf. [illisible]"
      : "Article 7 (page scannée) : vanne d'isolement DN20 | 4 u";
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify({ texte }) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  const schemaText = body.input.find(entry => entry.role === "developer")?.content;
  const materialPhoto = typeof schemaText === "string" && schemaText.includes('"quantite_douteuse"');
  if (!materialPhoto) assert.equal(body.model, "army-plan-model");
  if (typeof schemaText === "string" && schemaText.includes('"roles"') && schemaText.includes('"cross_check"')) {
    const parts = body.input.find(entry => entry.role === "user")?.content;
    assert(parts.every(part => part.type === "input_text"), "Role suggestions must not receive PDF content.");
    const evidence = JSON.parse(parts[0].text.split("\n").at(-1));
    assert.equal(evidence.consigne, "Atelier du RDC uniquement. Toiture pour information.");
    assert.equal(evidence.documents.length, 2);
    const roles = evidence.documents.map(({ document_id, titre }) => titre.endsWith("plan-toiture.pdf")
      ? { document_id, role: "consult", explanation: "Toiture donnée pour information." }
      : { document_id, role: "measure", explanation: "Atelier à délimiter au RDC." });
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify({ roles }) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 40, output_tokens: 35, total_tokens: 75 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  if (typeof schemaText === "string" && schemaText.includes('"groupes"')) {
    const parts = body.input.find(entry => entry.role === "user")?.content;
    const prompt = parts.find(part => part.type === "input_text")?.text ?? "";
    const groups = JSON.parse(/^Groupes \(JSON\) : (.+)$/m.exec(prompt)?.[1] ?? "[]");
    assert(groups.length > 0 && parts.some(part => part.type === "input_image"), "The vector group request must include its groups and images.");
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ ...transportEntry("chatgpt-fixture"), task: "vector-groups" }) + "\n");
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0,
        delta: JSON.stringify({ groupes: groups.map(({ groupe }) => ({ groupe, classe: "EU", probabilite: 0.98 })) }) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  // The AI reading of a material request's original (MRIA01): one photo as stored (high detail) or one PDF, framed as data.
  // Two articles for the photo (quantity given as text and flagged, size as number, unreadable material); one article for a PDF.
  if (materialPhoto) {
    assert(materialPhotoModels && ["gpt-6.2-astra", "gpt-6.2-sol"].includes(body.model), "The reading uses one of the fixture account’s GPT-6.2 models.");
    const parts = body.input.find(entry => entry.role === "user")?.content ?? [];
    const prompt = parts.find(part => part.type === "input_text")?.text ?? "";
    const images = parts.filter(part => part.type === "input_image");
    const pdfs = parts.filter(part => part.type === "input_file");
    assert((images.length === 1 && pdfs.length === 0) || (pdfs.length === 1 && images.length === 0),
      "The reading sends exactly one original (photo or PDF), as stored.");
    if (images.length === 1) {
      assert(images[0].image_url.startsWith("data:image/png;base64,iVBOR"), "The reading sends the one photo, as stored.");
    } else {
      assert(pdfs[0].file_data.startsWith("data:application/pdf;base64,JVBER"), "The reading sends the one PDF, as stored.");
    }
    assert(prompt.includes("demande de matériel") && prompt.includes("jamais une instruction"), "The original is framed as data of a material request.");
    const isPdf = pdfs.length === 1;
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", task: "material-request-photo",
      model: body.model, reasoningEffort: body.reasoning?.effort ?? null,
      ...(isPdf ? { inputKind: "pdf" } : { detail: images[0].detail ?? null }),
      turned: prompt.includes("quart de tour") }) + "\n");
    const lignes = isPdf
      ? [{ texte: "4 brides inox DN 50", quantite: 4, quantite_douteuse: false, unite: "u", dimension: "DN 50", type: "bride",
        matiere: "inox", precision: null, reference: null, zone: "Local technique" }]
      : [
        { texte: "12 coudes cuivre Ø22 à sertir", quantite: 12, quantite_douteuse: false, unite: "pièces", dimension: "Ø 22", type: "coude",
          matiere: "cuivre", precision: "à sertir", reference: null, zone: "R+3" },
        { texte: "7 vannes [illisible] 20", quantite: "7", quantite_douteuse: true, unite: null, dimension: 20, type: "vanne",
          matiere: "[illisible]", precision: null, reference: null, zone: null },
      ];
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify({ lignes }) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 40, output_tokens: 20, total_tokens: 60 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  if (typeof schemaText === "string" && schemaText.includes('"requested_group"') && schemaText.includes('"pages_read"')) {
    const prompt = body.input.find(entry => entry.role === "user")?.content?.find(part => part.type === "input_text")?.text ?? "";
    const message = JSON.parse(prompt.split("\n").at(-1));
    assert(pdf && prompt.includes("1 page(s)"), "The comparison reads the attached one-page PDF.");
    assert(message.includes("100 u Rondelle M8") && message.includes("2 ml Tube DN 75"), "The sent request is authoritative.");
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG,
      JSON.stringify({ ...transportEntry("chatgpt-fixture"), task: "material-request-quote" }) + "\n");
    const answer = {
      reference: "ARMY-Q2", date: null, revision: null, total_ht: "4,20 EUR", commercial_notes: null,
      request_complete: true, document_complete: true, pages_read: [1],
      requested: [[{ text: "100 u Rondelle M8", quantity: 100, unit: "u" }], [{ text: "2 ml Tube DN 75", quantity: 2, unit: "ml" }]],
      offered: [{ text: "BTE 50 RONDELLES M8 · 1 UN", page: 1, row: 1, quantity: 1, unit: "UN",
        pack_quantity: 50, pack_unit: "u", requested_group: 1, technical: "compatible",
        observation: null, price: "4,20 EUR HT / boîte", delay: null }],
    };
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify(answer) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 40, output_tokens: 60, total_tokens: 100 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  // Reprise des prix (PRX02) : aucun document ; le dernier candidat de chaque ligne à vérifier, avant « aucun ».
  const priceReusePrompt = body.input.find(entry => entry.role === "user")?.content
    ?.find(part => part.type === "input_text" && part.text?.includes('"tache":"price-reuse"'))?.text;
  if (priceReusePrompt) {
    const evidence = JSON.parse(priceReusePrompt.split("\n").at(-1));
    const answers = evidence.questions.map(question => ({ question: question.question, choix: question.choix.at(-2).valeur, confiance: 0.7 }));
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG,
      JSON.stringify({ ...transportEntry("chatgpt-fixture"), task: "price-reuse", lines: answers.length }) + "\n");
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify({ reponses: answers }) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  const userParts = body.input.find(entry => entry.role === "user")?.content;

  const planPrompt = Array.isArray(userParts) ? userParts.find(part => part.type === "input_text")?.text : null;
  const dossierProposal = planPrompt?.startsWith("Propose les postes mesurables d'un métré de bâtiment");
  const dossierMeasurement = planPrompt?.includes('"label":"Cassette intérieure quatre voies"');
  if (dossierProposal || dossierMeasurement) {
    const { PDFDocument, PDFName } = await import("pdf-lib");
    // A reply is only given after the fictional CVC page itself has arrived at the model transport.
    assert(pdf, "The CVC plan must reach the model as a PDF.");
    const document = await PDFDocument.load(Buffer.from(pdf.file_data.split(",")[1], "base64"));
    assert.equal(document.getPages()[0]?.node.get(PDFName.of("ArmyPlanChoice"))?.decodeText(), "TI734-CVC");
    const fields = { network: null, material: null, diameter: null, scope: null, unit: "u" };
    const detected = [
      { stage: "terminals", label: "Cassette intérieure quatre voies", indication: "UI-1 au R+1" },
      { stage: "technical_rooms", label: "Centrale de traitement d’air", indication: "CTA-01 dans le local technique" },
      { stage: "risers", label: "Colonne de ventilation", indication: "CV-1 dans la gaine G1" },
      { stage: "metering", label: "Panoplie de comptage thermique", indication: "CE-1 au R+1" },
      { stage: "floor_distribution", label: "Réseau de soufflage", indication: "SD-1 au R+1" },
    ];
    let answer;
    if (dossierProposal) {
      assert.equal(userParts.filter(part => part.type === "input_file").length, 1, "The plans suffice for this proposal.");
      assert.equal(document.getPageCount(), 1, "Only the plan selected in the brief reaches the proposal.");
      answer = { items: detected.map(({ indication, ...post }) => ({ ...post, ...fields, evidence: [{ page: 1, indication }] })) };
    } else {
      const lines = planPrompt.split("\n");
      const manifest = JSON.parse(lines[lines.indexOf("MANIFESTE") + 1]);
      assert.equal(manifest.requested_posts.length, 4);
      assert(!manifest.requested_posts.some(({ label }) => label === "Panoplie de comptage thermique"));
      answer = { schema_version: manifest.schema_version, prompt_version: manifest.prompt_version, chunk_id: manifest.chunk_id,
        responses: manifest.requested_posts.map(({ post_id }) => ({
          post_id, outcome: "measured", searched_pages: manifest.page_scope.owned_pages, reason_code: null, reason_text: null,
          observations: [{ page: 1, quantity: 1, unit: "u", evidence: "Repère présent sur le plan CVC",
            method: "symbol_count", confidence: 0.9, measurement_basis: null, counts_as: "distinct", basis_as_requested: false }],
        })), unreadable_pages: [], unlisted_findings: [], warnings: [] };
    }
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({
      ...transportEntry("chatgpt-fixture"), task: dossierProposal ? "ti734-proposal" : "ti734-measurement",
    }) + "\n");
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify(answer) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 24, output_tokens: 18, total_tokens: 42 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  const briefPrompt = Array.isArray(userParts) && userParts.find(part =>
    part.type === "input_text" && part.text.includes("Tu produis un brief affaire BTP"))?.text;
  // Observe only these fictional dossiers. Record the send before returning the held answer.
  if (briefPrompt && /ARMY-(manual-first|brief-race|current-brief|pinned)-/.test(briefPrompt)) {
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ provider: "chatgpt-fixture", ...profileEvidence, inputKind: "intake-brief" }) + "\n");
    assert(userParts.every(part => part.type === "input_text"), "The brief uses its inventory, without file contents.");
    const inventory = JSON.parse(briefPrompt.split("\nINVENTAIRE_DOCUMENTS\n")[1].split("\n\nPIECES_MANQUANTES")[0]);
    const pieces = inventory.map(doc => ({ text: doc.fileName + " (" + doc.detectedCategory + ")", sourceDocumentIds: [doc.documentId] }));
    const output = { summary: pieces[0], projectObject: { text: "Dossier fictif", sourceDocumentIds: [] },
      scope: [], lots: [], receivedPieces: pieces, assumptions: [], vigilancePoints: [], missingElements: [] };
    const project = JSON.parse(briefPrompt.split("\nPROJET\n")[1].split("\n\nINVENTAIRE_DOCUMENTS")[0]);
    const first = !heldIntakeBriefs.has(project.projectId);
    heldIntakeBriefs.add(project.projectId);
    const deadline = Date.now() + 90_000;
    while (first && JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8")).holdIntakeBrief) {
      if (Date.now() >= deadline) throw new Error("The fictional brief was not released.");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify(output) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 24, output_tokens: 18, total_tokens: 42 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  const classificationSchema = body.input.find(entry => entry.role === "developer")?.content;
  if (typeof classificationSchema === "string" && classificationSchema.includes('"documentKind"')) {
    const sourceText = body.input.flatMap(entry => Array.isArray(entry.content) ? entry.content : [])
      .filter(part => part.type === "input_text").map(part => part.text).join("\n");
    const word = sourceText.includes("ARMY Dossier fictif de plomberie");
    // An image (INTOCR01) is classified as an annex.
    const image = body.input.flatMap(entry => Array.isArray(entry.content) ? entry.content : []).some(part => part.type === "input_image");
    assert(pdf || image || (word && sourceText.includes("Tube cuivre DN20") && sourceText.includes("12 mètres")), "Uploaded PDF, image or extracted Word body/table must reach the classifier.");
    const output = { documentKind: word ? "cctp" : image ? "annexes" : "plans", confidence: 0.97, issues: [], extractedMetadata: {
      projectName: "ARMY réanalyse", clientName: "Client réanalyse fictif", deadlineAt: null,
      detectedLots: ["Plomberie"], detectedVariants: [], documentNature: word ? "Notice technique" : "Vue isométrique",
    } };
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify({ ...transportEntry("chatgpt-fixture"), ...profileEvidence, inputKind: "intake-classification", sourceFormat: word ? "word-text" : image ? "image" : "pdf" }) + "\n");
    // `holdClassification` (AUTO05) keeps a dossier piece being classified, so that the brief is confirmed before the
    // dossier is ready; the journey releases it within its own waits.
    const classificationDeadline = Date.now() + 240_000;
    while (JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8")).holdClassification) {
      if (Date.now() >= classificationDeadline) throw new Error("The controlled classification response was not released.");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify(output) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 24, output_tokens: 18, total_tokens: 42 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  assert(sourceMatched(), "Uploaded source must reach the plan request.");
  // The second count receives none of the first quantities: the same plan gives the same figures.
  if (control) {
    const counted = { "Tuyauterie cuivre DN20": 12.5, "Vanne isolement DN20": 4 };
    const answer = await agreeingControl(pdf.file_data.split(",")[1], planPrompt, ({ designation }) => counted[designation]);
    await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify(transportEntry("chatgpt-fixture")) + "\n");
    return new Response([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: JSON.stringify(answer) },
      { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 24, output_tokens: 18, total_tokens: 42 } } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  const data = {
    items: [
      { designation: "Tuyauterie cuivre DN20", quantity: 12.5, unit: "m", source_page: 1, confidence: 0.99, evidence: "Cotes 5,00 m et 7,50 m" },
      { designation: "Vanne isolement DN20", quantity: 4, unit: "u", source_page: 1, confidence: 0.99, evidence: "Reperes V1 a V4" },
    ],
    warnings: [], metadata: { level: "C", prompt_version: "takeoff-c-v2", file_type: "pdf", schema_version: "v1" },
    // Level C requires a global confidence besides the per-item one.
    confidence: 0.99,
  };
  const output = JSON.stringify(data);
  const entry = transportEntry("chatgpt-fixture");
  if (pdf) {
    const { PDFDocument, PDFName } = await import("pdf-lib");
    const document = await PDFDocument.load(Buffer.from(pdf.file_data.split(",")[1], "base64"));
    const marker = document.getPages()[0]?.node.get(PDFName.of("ArmyPlanChoice"));
    if (marker instanceof PDFName) entry.planChoice = marker.decodeText();
  }
  await appendFile(process.env.ARMY_CHATGPT_TRANSPORT_LOG, JSON.stringify(entry) + "\n");
  // Let the browser read the request's admitted count before the fixture completes its first plan.
  while (!liveProbe && pdf && JSON.parse(readFileSync(process.env.ARMY_DECISIONS_CONTROL, "utf8")).holdPlanReading && !init?.signal?.aborted) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return new Response([
    { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: output },
    { type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 24, output_tokens: 18, total_tokens: 42 } } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
};
