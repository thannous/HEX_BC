import { DxfRecords, num } from "./dxf-records";
import type { Affine } from "./geometry";

export type CadViewport = {
  box: [number, number, number, number];
  modelToPaper: Affine;
  frozen: string[];
  unsupported: boolean;
};
export type CadLayout = {
  name: string; order: number; owner: string; block: string;
  sheet: [number, number]; origin: [number, number]; mmPerUnit: number; rotation: number;
  viewports: CadViewport[]; unsupported: boolean;
};

const key = (value: string | undefined) => value?.trim().toUpperCase() ?? "";
export const isPaperBlock = (name: string) => /^[*$]PAPER_SPACE\d*$/i.test(name);

/** Some writers use 410, others just the block-record owner, or the containing BLOCK for inactive tabs. */
export function paperSpace(record: DxfRecords, containing: string, blocks: ReadonlyMap<string, string>) {
  if (isPaperBlock(containing)) return key(containing);
  const owner = blocks.get(key(record.first(330)));
  if (owner && isPaperBlock(owner)) return key(owner);
  const name = key(record.first(410));
  if (name && name !== "MODEL") return "LAYOUT:" + name;
  return num(record.first(67)) === 1 ? "*PAPER_SPACE" : "";
}

function viewport(record: DxfRecords): CadViewport | null {
  const get = (code: number, fallback = 0) => Number(record.first(code) ?? fallback);
  const flags = get(90);
  if (get(69) === 1 || get(68, 1) === 0 || (flags & 131072) !== 0) return null;
  const x = get(10), y = get(20), width = get(40), height = get(41), scale = height / get(45);
  const twist = get(51) * Math.PI / 180, a = scale * Math.cos(twist), b = scale * Math.sin(twist);
  // The target is in WCS, the view centre in DCS, and the window centre in paper space.
  const e = x - scale * get(12) - a * get(17) + b * get(27);
  const f = y - scale * get(22) - b * get(17) - a * get(27);
  const frozen = [];
  for (let i = 0; i < record.count; i++) if (record.codes[i] === 331) frozen.push(key(record.values[i]));
  return { box: [x - width / 2, y - height / 2, width, height], modelToPaper: [a, b, -b, a, e, f], frozen,
    unsupported: ![x, y, width, height, scale, a, b, e, f].every(Number.isFinite) || !(width > 0 && height > 0 && scale > 0)
      || (flags & (1 | 2 | 4 | 65536)) !== 0 || !!record.first(340) || get(16) !== 0 || get(26) !== 0 || get(36, 1) <= 0 };
}

/** AcDbPlotSettings and AcDbLayout reuse group codes, including 1, 70 and 330. */
function layout(record: DxfRecords): CadLayout | null {
  const plot = new Map<number, string>(), tab = new Map<number, string>();
  let section: Map<number, string> | undefined;
  for (let i = 0; i < record.count; i++) {
    const code = record.codes[i], value = record.values[i].trim();
    if (code === 100) section = value === "AcDbPlotSettings" ? plot : value === "AcDbLayout" ? tab : undefined;
    else section?.set(code, value);
  }
  const name = tab.get(1) ?? "", flags = Number(plot.get(70) ?? 0);
  if (!name || key(name) === "MODEL" || (flags & 1024)) return null;
  const value = (code: number, fallback = 0) => Number(plot.get(code) ?? fallback);
  const width = value(44), height = value(45), rotation = value(73), units = value(72, 1);
  // AcDbPlotSettings 75 is the selected standard scale. Some CAD writers leave 147 at its default 1.
  const standardScales = [0, 1/1536, 1/768, 1/384, 1/192, 1/128, 1/96, 1/64, 1/48, 1/32, 1/24,
    1/16, 1/12, 1/4, 1/2, 1, 1, 1/2, 1/4, 1/8, 1/10, 1/16, 1/20, 1/30, 1/40, 1/50, 1/100, 2, 4, 8, 10, 100, 1000];
  const ratio = flags & 16 ? standardScales[value(75, 16)] : value(142, 1) / value(143, 1);
  const mmPerUnit = (units === 0 ? 25.4 : 1) * ratio;
  return { name, order: Number(tab.get(71) ?? 0), owner: key(tab.get(330)), block: "", sheet: [width, height],
    origin: [value(40) + value(46), value(41) + value(47)], rotation, mmPerUnit, viewports: [],
    unsupported: ![width, height, mmPerUnit].every(v => Number.isFinite(v) && v > 0)
      || ![0, 1, 2, 3].includes(rotation) || ![0, 1].includes(units) || value(74, 5) !== 5 };
}

export class DxfLayoutIndex {
  private tabs: CadLayout[] = [];
  private spaces = new Map<string, { viewports: CadViewport[]; paper: boolean }>();
  readonly layerNames = new Map<string, string>();

  addTab(record: DxfRecords) {
    const tab = layout(record);
    if (tab) this.tabs.push(tab);
  }

  entity(space: string, record: DxfRecords) {
    let data = this.spaces.get(space);
    if (!data) this.spaces.set(space, data = { viewports: [], paper: false });
    if (record.type === "VIEWPORT") {
      const view = viewport(record);
      if (view) data.viewports.push(view);
    } else data.paper = true;
  }

  finish(blocks: ReadonlyMap<string, string>) {
    return this.tabs.filter(tab => {
      tab.block = key(blocks.get(tab.owner));
      const parts = [this.spaces.get(tab.block), this.spaces.get("LAYOUT:" + key(tab.name))];
      tab.viewports = parts.flatMap(part => part?.viewports ?? []);
      for (const view of tab.viewports) view.frozen = view.frozen.map(handle => this.layerNames.get(handle) ?? handle);
      tab.unsupported ||= tab.viewports.some(view => view.unsupported);
      return parts.some(part => part?.paper || part?.viewports.length);
    }).sort((a, b) => a.order - b.order);
  }
}
