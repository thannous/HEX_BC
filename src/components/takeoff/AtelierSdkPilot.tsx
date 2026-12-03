"use client";

import { definePrimitive } from "@ui-sdk/core";
import { createAgent, type AgentComponent } from "@ui-sdk/react/agent";
import { createParts } from "@ui-sdk/react/primitive";
import { useContext, useLayoutEffect, useMemo, useRef } from "react";
import { z } from "zod";

import { atelierProofs, type AtelierProof, type AtelierReviewNavigation } from "./atelier-review-navigation";
import { TakeoffToolViewContext, waitForAtelierPlan } from "./takeoff-tool-view";

const component = "mergeone-atelier-proof";
const primitive = definePrimitive({
  name: component,
  options: { value: "value", run: "callback" },
  state: ({ value }: { value: string; run: (ticket: string) => boolean }) => ({ value }),
  api: ({ options }) => ({
    filterGaps: (ticket: string) => options().run(ticket),
    openEvidence: (ticket: string) => options().run(ticket),
  }),
  agent: { actions: ["filterGaps", "openEvidence"] },
  slots: slot => ({ root: slot({}) }),
});
const Parts = createParts(primitive, { root: "span" });

const callSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("filterGaps"), ref: z.uuid(), filter: z.enum(["all", "review"]) }),
  z.strictObject({ action: z.literal("openEvidence"), ref: z.uuid() }),
]);
const querySchema = z.strictObject({ ref: z.uuid() });
const denied = { ok: false } as const;
const shorten = (name: string) => Array.from(name).slice(0, 60).join("");
const pending = new Map<string, { owner: string; ref: string; action: string; run: () => boolean }>();
const bridge = createAgent({
  allow({ ref, component: kind, action, args, confirm }) {
    const call = typeof args[0] === "string" && pending.get(args[0]);
    return !!call && kind === component && ref === call.ref && action === call.action && args.length === 1 && !confirm;
  },
});

function createSession(navigation: AtelierReviewNavigation) {
  const owner = crypto.randomUUID();
  const proofs = navigation.data.page.lines.flatMap(row => atelierProofs(row)
    .filter(proof => !navigation.workshop || navigation.currentProof(proof))
    .map(proof => ({ proof, visible: { ref: crypto.randomUUID(), label: shorten(row.label), plan: navigation.data.proofPlanNames?.[proof.answerId] ? shorten(navigation.data.proofPlanNames[proof.answerId]) : null, page: proof.page } })));
  let lifetime: AbortController | null = null;
  let acting = false;
  const active = () => lifetime !== null && !lifetime.signal.aborted && navigation.current();
  const own = (entry: AgentComponent) => !entry.offPage && entry.component === component && entry.value === owner;
  const current = () => active() ? bridge.snapshot().find(own) : undefined;
  const canAct = () => active() && navigation.data.canReview;
  const project = (entry: AgentComponent) => ({
    ref: owner,
    filter: navigation.data.filter.gap === "review" ? "review" : "all",
    proofs: proofs.map(({ visible }) => visible),
    actions: canAct() ? entry.actions.filter(action => action === "filterGaps" || (action === "openEvidence" && proofs.length)) : [],
  });

  function snapshot() {
    const entry = current();
    return entry ? project(entry) : null;
  }

  async function query(input: unknown) {
    const parsed = querySchema.safeParse(input);
    if (!active() || !parsed.success) return null;
    const ref = parsed.data.ref;
    const proof = proofs.find(({ visible }) => visible.ref === ref);
    if (ref !== owner && !proof) return null;
    const results = await bridge.query({ kind: component });
    const entry = active() && Array.isArray(results) ? results.find(own) : undefined;
    return entry ? proof?.visible ?? project(entry) : null;
  }

  async function perform<T>(action: "filterGaps" | "openEvidence", run: () => T | null, signal?: AbortSignal) {
    if (!lifetime || !canAct() || acting || signal?.aborted) return null;
    const entry = current();
    if (!entry || !entry.actions.includes(action)) return null;
    const cancellation = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;

    acting = true;
    const ticket = crypto.randomUUID();
    let target: T | null = null;
    pending.set(ticket, { owner, ref: entry.ref, action, run: () => {
      if (cancellation.aborted) return false;
      target = run();
      return target !== null;
    } });
    try {
      const result = await bridge.act({ steps: [{ ref: entry.ref, action, args: [ticket] }] }, { signal: cancellation });
      return result.ok ? target : null;
    } catch {
      return null;
    } finally {
      pending.delete(ticket);
      acting = false;
    }
  }

  return {
    owner, snapshot, query,
    filter: (section: string | null | undefined, signal: AbortSignal) => perform("filterGaps", () => navigation.filter(true, section), signal),
    open: (proof: AtelierProof, signal: AbortSignal) => perform("openEvidence", () => navigation.open(proof, true), signal),
    act(input: unknown) {
      const parsed = callSchema.safeParse(input);
      if (!parsed.success) return null;
      const call = parsed.data;
      if (call.action === "filterGaps") return call.ref === owner && {
        proof: null, target: perform(call.action, () => navigation.filter(call.filter === "review")),
      };
      const proof = proofs.find(({ visible }) => visible.ref === call.ref)?.proof;
      return proof ? { proof, target: perform(call.action, () => navigation.open(proof, true)) } : null;
    },
    start() { lifetime = new AbortController(); },
    stop() { lifetime?.abort(); },
    run(ticket: string) {
      const call = pending.get(ticket);
      if (!canAct() || call?.owner !== owner) return false;
      pending.delete(ticket);
      return call.run();
    },
  };
}

export type AtelierSdkPilotProps = { navigation: AtelierReviewNavigation; testTransport: boolean };

export function AtelierSdkPilot({ navigation, testTransport }: AtelierSdkPilotProps) {
  const session = useMemo(() => createSession(navigation), [navigation]);
  const transport = useRef<HTMLSpanElement>(null);
  const toolViews = useContext(TakeoffToolViewContext);
  useLayoutEffect(() => {
    session.start();
    const release = toolViews?.publish("atelierSdk", { navigation, filter: session.filter, open: session.open });
    const element = transport.current;
    async function act(input: unknown) {
      const move = session.act(input);
      if (!move) return denied;
      if (!move.proof) return (await move.target) === null ? denied : { ok: true };
      const visit = await move.target;
      if (!visit) return denied;
      const plan = toolViews && await waitForAtelierPlan(toolViews, navigation, visit, move.proof);
      return { ok: plan?.painted === true, navigation: "opened", painted: plan?.painted === true };
    }
    function receive(event: Event) {
      if (!(event instanceof CustomEvent) || event.target !== element || !element?.isConnected) return;
      const detail = event.detail as { op?: unknown; input?: unknown; reply?: (value: unknown) => void } | null;
      if (typeof detail?.reply !== "function") return;
      if (detail.op === "snapshot" && detail.input === undefined) detail.reply(session.snapshot());
      else if (detail.op === "query") void session.query(detail.input).then(detail.reply, () => detail.reply?.(null));
      else if (detail.op === "act") void act(detail.input).then(detail.reply, () => detail.reply?.(denied));
      else detail.reply(denied);
    }
    element?.addEventListener("mergeone:atelier-pilot", receive);
    return () => {
      session.stop();
      release?.();
      element?.removeEventListener("mergeone:atelier-pilot", receive);
    };
  }, [session, navigation, testTransport, toolViews]);

  return <>
    <Parts.Root key={session.owner} className="sr-only" value={session.owner} run={session.run} aria-label="Consultation des preuves" />
    {testTransport && <span ref={transport} hidden data-atelier-pilot-transport="" />}
  </>;
}
