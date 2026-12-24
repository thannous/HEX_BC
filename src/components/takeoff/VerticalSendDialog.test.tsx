import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { VerticalSendDialog } from "./VerticalSendDialog";

const lock = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn() }));
vi.mock("@/lib/takeoff/apply-draft-lock", () => ({ ensureTakeoffApplyDraftLock: lock.acquire }));
vi.mock("@/lib/estimates/client-locks", () => ({ releaseEstimateDraftLock: lock.release }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste", () => ({ readVerticalReceiptAction: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const project = id(9), item = id(3), version = id(4);
const versions = [{id: version, label: "V1 · Chantier fictif", currency: "EUR"}];
const response = (data:unknown) => Response.json({ok:true, data});
const amount = {before:3198, after:3198, lines:{[item]:[3198,3198]}};
const source = {id:id(2),revision:1,quantity:25.3,unit:"m",active:true,measure:"length",scope_kind:"all",shaft_number:null,
  shaft_label:null,verticals_count:2,left_out_count:0,lines:[{nature:"EU",material:"PVC",diameter:"Ø100"}]};
const line = {item_id:item,label:"Colonne EU",status:"sent",selected:false,receipt_id:null,reason:null,action:"set",usage:null,
  estimate_item_id:id(5),title:"Ligne EU",unit:"m",source,previous:{quantity:25.3,selection:source},plan_quantity:0,reference:null,
  gap:null,review_gap:false,expected_quantity:26,quantity_before:26,quantity_after:26,sections:[],ht_before:3198};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("conserve la même intention après une réponse 200 illisible et retrouve la décision de conservation sans reprendre le bail", async () => {
  const user = userEvent.setup();
  const confirmations: Array<{request_id:string}> = [];
  lock.acquire.mockResolvedValue({acquired:true, shouldRelease:true});
  lock.release.mockResolvedValue(true);
  vi.stubGlobal("fetch", vi.fn(async (url:string, init:RequestInit) => {
    const command = JSON.parse(String(init.body));
    if (url.endsWith("/preview")) {
      const selected = command.choices.length > 0;
      return response({versions, version_id:version, digest:"a".repeat(64), amounts:amount, lines:[
        {...line, selected, action:selected?"keep":"set", usage:selected?"achat":null,
          reason:selected && !command.choices[0].keep ? "Confirmez la conservation de la ligne." : null}
      ]});
    }
    confirmations.push(command);
    if (confirmations.length === 1) return new Response("",{status:200});
    return response({receipt_id:id(6), version_id:version, replayed:true, currency:"EUR", amounts:amount, lines:[
      {item_id:item,target_id:id(7),estimate_item_id:id(5),action:"keep",usage:"achat",old_part_id:id(8),new_part_id:null,
        quantity_before:26,quantity_after:26,ht_before:3198,ht_after:3198},
    ]});
  }));
  const first = render(<VerticalSendDialog projectId={project} disabled={false} readOnly={false} />);
  await user.click(screen.getByRole("button",{name:"Envoyer les liaisons verticales au devis"}));
  await user.click(await screen.findByRole("checkbox",{name:"Retirer la part du devis"}));
  expect((await screen.findByRole("button",{name:"Confirmer la sélection"}) as HTMLButtonElement).disabled).toBe(true);
  await user.click(await screen.findByRole("checkbox",{name:"Conserver cette ligne et sa quantité comme saisie"}));
  await user.click(await screen.findByRole("button",{name:"Confirmer la sélection"}));
  await screen.findByRole("button",{name:"Retrouver le reçu"});
  expect(screen.getAllByText(/La réponse est incertaine/)).toHaveLength(1);
  first.unmount();
  render(<VerticalSendDialog projectId={project} disabled={false} readOnly={false} />);
  await user.click(screen.getByRole("button",{name:"Envoyer les liaisons verticales au devis"}));
  // Reopened, the dialog still says why it offers no part to choose.
  expect(await screen.findByText(/La réponse est incertaine/)).toBeTruthy();
  await user.click(await screen.findByRole("button",{name:"Retrouver le reçu"}));
  await screen.findByText("Ligne et quantité conservées comme saisie");
  expect(screen.getByText(/Usage : achat/)).toBeTruthy();
  expect(confirmations).toHaveLength(2);
  expect(confirmations[1]).toEqual(confirmations[0]);
  expect(lock.acquire).toHaveBeenCalledTimes(1);
  expect(lock.release).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem(`takeoff-vertical-confirmation:${project}`)).toBeNull();
});

it("demande un brouillon en présence de deux versions et laisse une part retirée décochée", async () => {
  const user = userEvent.setup();
  const requested:unknown[]=[];
  vi.stubGlobal("fetch",vi.fn(async (_url:string,init:RequestInit) => {
    const body=JSON.parse(String(init.body));
    requested.push(body);
    return response({versions:[...versions,{id:id(11),label:"V2 · Copie",currency:"CHF"}],
      version_id:body.version_id ?? null,digest:body.version_id ? "b".repeat(64) : null,
      amounts:body.version_id ? {before:0,after:0,lines:{}} : null,
      lines:body.version_id ? [{...line,previous:null,receipt_id:id(6),status:"withdrawn"}] : []});
  }));
  render(<VerticalSendDialog projectId={project} disabled={false} readOnly={false} />);
  await user.click(screen.getByRole("button",{name:"Envoyer les liaisons verticales au devis"}));
  const destination=await screen.findByRole("combobox",{name:"Brouillon du devis"});
  expect((destination as HTMLSelectElement).value).toBe("");
  await user.selectOptions(destination,id(11));
  await screen.findByText(/Retirée du devis/);
  expect((screen.getByRole("checkbox",{name:"Envoyer la part de ce poste"}) as HTMLInputElement).checked).toBe(false);
  expect((screen.getByRole("button",{name:"Confirmer la sélection"}) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(()=>expect(requested).toContainEqual({version_id:id(11),choices:[]}));
  // V2 may be sealed or deleted while the dialog is closed: reopening asks for the drafts again, without it, and without
  // a part chosen before (it may have been removed from its poste in the meantime).
  await user.click(screen.getByRole("checkbox",{name:"Envoyer la part de ce poste"}));
  await waitFor(()=>expect(requested).toContainEqual({version_id:id(11),choices:[{item_id:item,action:"set"}]}));
  await user.keyboard("{Escape}");
  requested.length=0;
  await user.click(screen.getByRole("button",{name:"Envoyer les liaisons verticales au devis"}));
  await waitFor(()=>expect(requested).toContainEqual({choices:[]}));
  expect(requested).not.toContainEqual({version_id:id(11),choices:[]});
  expect(requested).not.toContainEqual({choices:[{item_id:item,action:"set"}]});
});
