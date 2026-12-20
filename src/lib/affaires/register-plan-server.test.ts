import { beforeEach, describe, expect, it, vi } from "vitest";
import { planReadingReservations } from "@/lib/takeoff/plan-reading-inputs";
import { createEmptyTakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { toPreparationPlanSource } from "@/lib/takeoff/preparation-sources";
import { applyRegisterPlanDecision, readRegisterPlans } from "./register-plan-server";

const projectId = "11111111-1111-4111-8111-111111111111";
const entryId = "22222222-2222-4222-8222-222222222222";
const target = { projectId, entryId, expectedUpdatedAt: "date" };
const input = { ...target, revision: 3, fingerprint: "copies", answer: "Ne compter qu’une fois." };
const entry = { id:entryId, updated_at:"date", text:"Avant de cumuler les métrés", kind:"assumption", status:"open", briefSourceIds:["a","b"] };
const mapping = new Map([["plan1","a"],["plan2","b"]]);
const access = vi.fn();
const save = vi.fn();
const read = vi.fn();

vi.mock("@/lib/takeoff/feature-flags", () => ({assertTakeoffEnabled:vi.fn()}));
vi.mock("./access-server", () => ({
  requireAffaireAccess: async () => ({context: { userId:"responsable", supabase:{ from:() => ({
    select(){return this;}, eq(){return this;}, maybeSingle:async () => ({data:entry}),
  }) } }}),
}));
vi.mock("./register-store-server", () => ({
  REGISTER_ACCESS:{}, ENTRY_SELECT:"*", normalizeAffaireRegisterEntryRow:(row:unknown) => row, toAffaireRegisterEntry:(row:unknown) => row,
}));
vi.mock("@/lib/takeoff/preparation-repository", () => ({
  assertPreparationProjectAccess:(...args: unknown[]) => access(...args),
  preparationConflict:(msg:string) => { throw new Error(msg); },
  readPreparationSourceRows:async () => ({intakeByPlan:mapping}),
}));
vi.mock("@/lib/takeoff/preparation-server", () => ({
  loadPreparation:() => read(), saveTakeoffPreparation:(...args:unknown[]) => save(...args),
}));

function plan(id:string): TakeoffPreparationSource {
  return {...toPreparationPlanSource({id, file_name:"Plan.pdf", file_path:"source/"+id, file_size_bytes:32, plan_set_id:"jeu", page_count:1}), active:true};
}
function ready() {
  const draft = createEmptyTakeoffPreparation();
  draft.sources = [{...plan("plan1"),plan_scope:"zone"}, {...plan("plan2"),plan_scope:"reference"}];
  return {draft,revision:3,sourceFingerprint:"copies",changedSourceIds:[]};
}

describe("register plan decisions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entry.text = "Avant de cumuler les métrés";
    entry.briefSourceIds = ["a","b"];
    read.mockImplementation(ready);
    save.mockResolvedValue({ revision:4 });
  });
  it("matches by dossier ids even with identical names and never changes scope or countable pages", async () => {
    const check = await readRegisterPlans(target);
    expect(check.plans.map(p => [p.id,p.measure])).toEqual([["a",true],["b",false]]);
    expect(save).not.toHaveBeenCalled();
    await applyRegisterPlanDecision(input);
    expect(access).toHaveBeenLastCalledWith(expect.anything(),projectId,true);
    const {draft, expectedRevision} = save.mock.calls[0][0];
    expect(expectedRevision).toBe(3);
    expect(save.mock.calls[0][1]).toEqual({ entryId, expectedAt: target.expectedUpdatedAt });
    expect(draft.sources).toEqual(ready().draft.sources);
    expect(draft.unknowns).toMatchObject([{answer:input.answer, status:"answered", responsible:"responsable"}]);
    expect(planReadingReservations(draft)).toHaveLength(1);
    expect(planReadingReservations({...draft, sources: draft.sources.slice(1)})).toHaveLength(0);
    expect(planReadingReservations({...draft, sources: [draft.sources[0], {...draft.sources[1], revision:"D"}]})).toHaveLength(0);
    read.mockReturnValue({...ready(), draft});
    expect((await readRegisterPlans(target)).answer).toBe(input.answer);
    await applyRegisterPlanDecision({...input, answer:"Complément vérifié"});
    expect(save.mock.calls[1][0].draft.unknowns).toHaveLength(1);
  });
  it("changes just the selected plan index after explicit review", async () => {
    entry.text = "Vérifier l’indice du plan";
    entry.briefSourceIds = ["b"];
    await applyRegisterPlanDecision({...input, index:"C"});
    const draft = save.mock.calls[0][0].draft;
    expect(draft.sources[0]).toEqual(ready().draft.sources[0]);
    expect(draft.sources[1]).toMatchObject({revision:"C", plan_scope:"reference",confirmed:false});
    expect(draft.unknowns).toEqual([]);
  });
  it.each([{revision:4},{sourceFingerprint:"changed"},{confirmedAt:"already"},{changedSourceIds:["plan1"]},{needsSave:true}])(
    "does not override a stale or confirmed draft %o", async change => {
      read.mockReturnValue({...ready(),...change});
      await expect(applyRegisterPlanDecision(input)).rejects.toThrow();
      expect(save).not.toHaveBeenCalled();
    });
  it("excludes superseded versions from the offered choices", async () => {
    const state = ready();
    state.draft.provenance = {kind:"dossier", rule_version:1, plan_set_id:"jeu", converted_from_legacy:false,
      brief_context:{lots:[],zones:[],buildings:[]}};
    const [left,right] = state.draft.sources;
    left.content_hash = "1".repeat(64);
    right.content_hash = "2".repeat(64);
    state.draft.plan_revision_decisions = [{choice:"left",
      left:{document_id:left.document_id,content_hash:left.content_hash},
      right:{document_id:right.document_id,content_hash:right.content_hash}}];
    read.mockReturnValue(state);
    const check = await readRegisterPlans(target);
    expect(check.plans.some(plan => plan.id === "b")).toBe(false);
    await expect(applyRegisterPlanDecision(input)).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
  });
  it("refuses unmatched, inactive or changed controls and enforces write access", async () => {
    await expect(applyRegisterPlanDecision({...input,expectedUpdatedAt:"old"})).rejects.toThrow();
    const state = ready();
    state.draft.sources[1].active = false;
    read.mockReturnValue(state);
    await expect(applyRegisterPlanDecision(input)).rejects.toThrow();
    access.mockRejectedValueOnce(new Error("Interdit"));
    await expect(applyRegisterPlanDecision(input)).rejects.toThrow("Interdit");
    expect(save).not.toHaveBeenCalled();
  });
});
