import { dxfBytes, layer, line, rec, text, type DxfFixture } from "./dxf.test-utils";

/** Two physical sheets showing the same model through distinct windows, in reverse storage order. */
export function paperLayoutFixture(options: { mixed?: boolean; standard?: boolean; externalOnly?: boolean; stale?: boolean } = {}) {
  const tab = (name: string, owner: string, order: number, width: number) => rec("LAYOUT", [330,"Dict"],
    [100,"AcDbPlotSettings"], [1,"Imprimante"], [44,width], [45,210], [72,1], [74,5], [70,options.standard ? 16 : 0], [75,25], [147,1],
    [100,"AcDbLayout"], [1,name], [71,order], [330,owner]);
  const view = (owner: string, height: number) => rec("VIEWPORT", [330,owner], [67,1], [69,2], [10,100], [20,80],
    [40,70], [41,60], [12,2], [22,3], [45,height], [331,"F1"]);
  const fixture: DxfFixture = {
    header: [[9,"$ACADVER"],[1,"AC1021"],[9,"$INSUNITS"],[70,6]],
    layers: [layer("EAU"), layer("GELE", 1, [5,"F1"])],
    blockRecords: [rec("BLOCK_RECORD", [5,"A"], [2,"*Paper_Space"]), rec("BLOCK_RECORD", [5,"B"], [2,"*Paper_Space0"])],
    blocks: [{ name: "*Paper_Space0", entities: [view("B", 6), text("0", 8, 8, 2, "Cartouche etage")] }],
    entities: options.externalOnly ? [line("EAU", 170, 70, 200, 70), view("A", 3)] : [line("EAU", -10, 3, 10, 3), line("GELE", 0, 3, 2, 3), text("0", 180, 90, 2, "ECHELLE 1:500"),
      view("A", options.stale ? 6 : 3), ...(options.mixed ? [view("A",6)] : []),
      ...(options.stale || options.mixed ? [text("0", 8, 12, 2, "Echelle 1:50 / Format 297x210", [410,"RDC"])] : []),
      text("0", 8, 8, 2, "Cartouche RDC", [410,"RDC"])],
    objects: [tab("Etage","B",2,420), tab("RDC","A",1,297)],
  };
  return dxfBytes(fixture);
}
