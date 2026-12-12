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
  const result = checkOffer({totalCents:1008, currency:"EUR", version:1, date:"", client:null, clauses:"", labels:["Tube"]}, doc);
  expect(result.map(c => c.niveau)).toEqual(["info"]);
});

it("détecte le transfert d’un montant entre deux kits à total inchangé", async () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["1","Kit A",null,null,null,15], ["2","Kit B",null,null,null,25], [null,"Total HT",null,null,null,40],
  ]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,"DPGF");
  const content = XLSX.write(book,{type:"array",bookType:"xlsx"});
  const doc = await extractOffer({name:"DPGF.xlsx",size:content.byteLength,arrayBuffer:async () => content} as File, new AbortController().signal);
  const facts = {totalCents:4000, currency:"EUR" as const,version:1,date:"",client:null,clauses:"",labels:["Kit A","Kit B"]};
  const rows = facts.labels.map((label,i)=>({id:String(i),label,quantity:null,pu:null,gross:1500+1000*i}));
  expect(checkOffer({...facts,rows},doc).map(c=>c.niveau)).toEqual(["info"]);
  const changed = checkOffer({...facts,rows:rows.map(r=>({...r,gross:2000}))},doc);
  expect(changed.filter(c=>c.niveau === "alerte").map(c=>c.ligne)).toEqual(["0","1"]);
});

it("distingue deux kits de même libellé et contrôle la devise du format Excel", async () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["01.1","Kit",null,null,null,10], ["02.1","Kit",null,null,null,20], [null,"Total HT",null,null,null,30],
  ]);
  sheet.F3.z = '"£"#,##0.00';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,"DPGF");
  const content = XLSX.write(book,{type:"array",bookType:"xlsx"});
  const doc = await extractOffer({name:"DPGF.xlsx",size:content.byteLength,arrayBuffer:async () => content} as File, new AbortController().signal);
  const rows = ["01.1","02.1"].map((number,i)=>({number,id:String(i),label:"Kit",quantity:null,pu:null,gross:2000-1000*i}));
  const facts = {totalCents:3000, currency:"USD" as const,version:1,date:"",client:null,clauses:"",labels:["Kit","Kit"],rows};
  const cards = checkOffer(facts,doc);
  expect(cards[0].titre).toBe("Devise du total différente");
  expect(cards.filter(c=>c.ligne).map(c=>c.ligne)).toEqual(["0","1"]);
  expect(checkOffer({...facts,currency:"GBP"},doc)[0].niveau).toBe("info");
});
