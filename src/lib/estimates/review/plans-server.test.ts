import { beforeEach, expect, it, vi } from "vitest";
import { planReview } from "./plans-server";

const fixture = vi.hoisted(() => ({
  snapshot:vi.fn(), read:vi.fn(), lines:vi.fn(), traces:vi.fn(), match:vi.fn(), get:vi.fn(), register:vi.fn(),
}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: async () => ({context:{}}) }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: async () => {
  const builder = {select:vi.fn().mockReturnThis(),match:fixture.match.mockReturnThis(),eq:vi.fn().mockReturnThis(),
    order:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),is:vi.fn().mockReturnThis(),abortSignal:fixture.get};
  return {tenantId:"entreprise",supabase:{from:() => builder}};
} }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({readPreparationRecord:fixture.read,
  readPreparationPlanFiles:async () => [{id:"p1"},{id:"p2"}]}));
vi.mock("@/lib/takeoff/preparation-sources", () => ({getPreparationPlanSourceVersion:() => "v1"}));
vi.mock("@/lib/takeoff/preparation-source-loader", () => ({parsePreparationSnapshot:fixture.snapshot}));
vi.mock("@/lib/takeoff/rules/plan-revisions-server", () => ({readPlanRevisionSelection:async () => (source:{document_id:string}) =>
  source.document_id === "p2" ? ["remplacé"] : []}));
vi.mock("@/lib/takeoff/vertical-register-server", () => ({loadTakeoffVerticalRegister:fixture.register}));
vi.mock("@/lib/takeoff/item-table-server", () => ({loadItemLines:fixture.lines}));
vi.mock("@/lib/takeoff/plan-traces/server", () => ({readPlanTraces:fixture.traces}));

const signal = new AbortController().signal;
const plan = {plan_file_id:"p1",plan_logical_id:"a",plan_content_sha256:"abc"};
const observations = [1,2,3].map(page => ({role:"contribution",page,row:{quantity:page,unit:"m",isExcluded:page===2}}));
const reading = {answer:{answerId:"id",outcome:"measured", observations, unreadablePages:[], anomalies:[]},decision:{kind:"accepted"}};
const line = {itemId:"tube", label:"Tube acier", readings:[reading]};
beforeEach(() => {
  vi.resetAllMocks();
  fixture.snapshot.mockReturnValue({preparation:{sources:["p1","p2"].map(document_id => ({
    document_id, document_name:"Gaine Est", kind:"plan", active:true, confirmed:true, pages:[1,2], content_hash:"abc", source_version:"v1",
  }))}});
  fixture.read.mockResolvedValue({revision:2});
  fixture.register.mockResolvedValue({levels:[], verticals:[], shafts:[]});
  fixture.get.mockResolvedValue({data:[{...plan,id:"id",job_id:"job",item_id:"tube"},{...plan,id:"old",item_id:"tube"}]});
  fixture.lines.mockResolvedValue({lines:[line]});
});
it("lit la copie confirmée, les pages retenues et les contributions courantes du bon projet", async () => {
  const {cards} = await planReview("projet",{theme:"reseaux"},signal);
  expect(fixture.match).toHaveBeenCalledWith({tenant_id:"entreprise",project_id:"projet"});
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({page:1,lecture:"job",poste:"tube"});
  expect(cards[0].constat).toContain("1 m");
});
it("ne reprend ni la quantité d'une lecture en reprise ni celle remplacée par une saisie", async () => {
  fixture.lines.mockResolvedValueOnce({lines:[{...line,readings:[{...reading,attempt:{unit:"running"}}]}]})
    .mockResolvedValueOnce({lines:[{...line,entry:{quantity:12}}]});
  const run = () => planReview("projet",{theme:"reseaux"},signal);
  expect((await run()).cards[0].constat).toContain("Mesure à confirmer");
  expect((await run()).cards).toEqual([]);
});
it("filtre les copies remplacées et les anciennes empreintes avant la limite des 30 plans", async () => {
  fixture.get.mockResolvedValue({data:[...Array.from({length:31},(_,i) => ({...plan,plan_logical_id:String(i),plan_file_id:"p2"})),
    {...plan,plan_content_sha256:"ancienne"},plan]});
  fixture.traces.mockResolvedValue({pages:[]});
  await planReview("projet",{theme:"detail"},signal);
  expect(fixture.traces).toHaveBeenCalledExactlyOnceWith("projet",{planLogicalId:"a",planContentSha256:"abc"});
});
it("refuse les résultats si la préparation a changé entre-temps", async () => {
  fixture.read.mockResolvedValueOnce({revision:1});
  await expect(planReview("projet",{theme:"reseaux"},signal)).rejects.toThrow("préparation a changé");
});

it("inclut les postes exclusivement verticaux et distingue une révision du registre devenue obsolète", async () => {
  const part = {active:true,status:"counted",registerRevision:3,stackRevision:1,quantity:12,unit:"m",lines:[]};
  fixture.get.mockResolvedValueOnce({data:[]}).mockResolvedValueOnce({data:[{item_id:"tube"}]});
  fixture.lines.mockResolvedValue({lines:[{...line,readings:[],verticalPart:part}]});
  fixture.register.mockResolvedValue({levels:[],verticals:[],shafts:[],revision:4,stack_revision:1});
  const result = await planReview("projet",{theme:"reseaux"},signal);
  expect(fixture.lines).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({itemIds:["tube"]}));
  expect(result.cards[0].constat).toContain("à revalider");
  expect(result.cards[0].constat).not.toContain("12 m");
  expect(result.cards[0].verticales).toBe(true);
});
