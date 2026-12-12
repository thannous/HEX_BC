import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import { extractOffer } from "./extract-offer";
import { checkOffer } from "@/lib/estimates/review/documents";

it("relit le classeur local, y compris les millièmes de quantité, sans charger de pièce dans une action", async () => {
  const sheet = XLSX.utils.aoa_to_sheet([["1","Tube",2.015,"m",5,10.08], [null,"Total HT",null,null,null,10.08]]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,"DPGF");
  const content = XLSX.write(book,{type:"array",bookType:"xlsx"});
  const file = {name:"DPGF.xlsx",size:content.byteLength,arrayBuffer:async () => content} as File;
  const doc = await extractOffer(file,new AbortController().signal);
  expect(doc.rows?.[0]).toMatchObject({label:"Tube", quantity:2.015, pu:500, gross:1008});
  const result = checkOffer({total:"10,08 €", version:1, date:"", client:null, clauses:"", labels:["Tube"]}, doc);
  expect(result.map(c => c.niveau)).toEqual(["info"]);
});
