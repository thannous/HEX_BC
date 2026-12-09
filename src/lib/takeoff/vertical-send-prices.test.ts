import { readFileSync } from "node:fs";
import { describe,expect,it } from "vitest";
import { computeEstimateV3Canonical } from "@/lib/estimates/engine-v3/canonical";
import { composeDpgfTarget, type DpgfContribution } from "./dpgf-composition";
import { designateHistoricalParts } from "./item-send-contributions";
import { roundedMeasure } from "./page-replacement";
import { verticalSendPrices } from "./vertical-send-prices";
import type { VerticalPreviewLine } from "./vertical-send-contracts";

const source=readFileSync("supabase/tests/fixtures/vertical-quote-vectors.sql","utf8").split("$vectors$")[1];
const vectors=JSON.parse(source) as {
  pricing:{input:{items:Array<{id:string;quantity:number}>,params:unknown};before:number[];after:number[];quantity:number};
  history:{block:DpgfContribution;cases:Array<{incoming:string|null;native:Array<{job_id:string;ids:string[]}>;kept:number;ambiguous:boolean}>};
  quantity:Array<[number|null,number,number,number]>;
};

describe("envoi des liaisons verticales",()=>{
  it("répartit au centime la remise fixe et l’arrondi commercial sur toutes les lignes du devis au PU imposé",()=>{
    const {input,before,after,quantity}=vectors.pricing;
    const line = { item_id:input.items[0].id,estimate_item_id:input.items[0].id, action:"set", selected:true,
      reason:null, quantity_after:quantity } as VerticalPreviewLine;
    expect(verticalSendPrices(input,[line])).toEqual({before:before[0],after:after[0],lines:{[line.item_id]:[before[1],after[1]]}});
    expect(computeEstimateV3Canonical(input).lines[1].line_total_ht_cents).toBe(before[2]);
    expect(computeEstimateV3Canonical({...input,items:[{...input.items[0],quantity},input.items[1]]}).lines[1].line_total_ht_cents).toBe(after[2]);
  });
  it.each(vectors.history.cases)("désigne les blocs historiques selon leur job et leurs sources natives (%#)",test=>{
    const result=designateHistoricalParts({version:2,reference:null,contributions:[vectors.history.block]},test.incoming,test.native);
    expect(result.parts).toHaveLength(test.kept);
    expect(result.ambiguous).toBe(test.ambiguous);
  });
  it.each(vectors.quantity)("compose la référence %s, les plans %s et la verticale %s avant d’arrondir à %s m",(ref,plan,vertical,expected)=>{
    expect(roundedMeasure(composeDpgfTarget(ref,[{...vectors.history.block,quantity:plan,protective:0}],vertical).priced,1)).toBe(expected);
  });
});
