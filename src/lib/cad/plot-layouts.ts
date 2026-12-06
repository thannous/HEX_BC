import { PDFDocument, PDFHexString, PDFName, StandardFonts, type PDFRef } from "pdf-lib";
import { readDxf } from "./dxf";
import type { CadViewport } from "./dxf-layouts";
import { CAD_PATH_COMPOUND, CAD_PATH_FILLED, cadOpenGates, type CadDrawing } from "./model";
import { cadPdfPath, pdfColor, pdfNumber as n } from "./pdf-operators";
import { IDENTITY } from "./geometry";
import { visibleCadPath } from "./layout-visibility";
import { CAD_PLOT_LIMITS, CadPlotError, type CadPlot, type CadPlotOptions } from "./plot-contracts";
import { CAD_CAP_HEIGHT, CAD_LINE_SPACING, cadFirstBaseline, cadTextLines } from "./text-layout";

/** Repeated views of a large model must share the same bounded worker budget as their PDF. */
export async function plotLayouts(model: CadDrawing, bytes: Uint8Array, options: CadPlotOptions): Promise<CadPlot> {
  const wanted = new Set(options.layouts);
  const tabs = (model.layouts ?? []).filter(tab => wanted.has(tab.name));
  if (!tabs.length || tabs.length !== wanted.size || tabs.some(tab => tab.unsupported)) throw new CadPlotError("unsupported_layout");
  if (model.truncated) throw new CadPlotError("truncated");
  const limits = { ...CAD_PLOT_LIMITS, ...options.limits };
  if (tabs.length > 128 || bytes.length * tabs.length > 512 * 1024 * 1024) throw new CadPlotError("layout_limit");
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = doc.embedStandardFont(StandardFonts.Helvetica), glyphs = new Set(font.getCharacterSet());
  const layerRefs = new Map<string, { tag: string; ref: PDFRef }>();
  const visible = new Map(model.layers.map((layer, i) => [layer.name, options.shown?.[i] ?? layer.visible]));
  const pages: NonNullable<CadPlot["layoutPages"]> = [];
  let pathCount = 0, textCount = 0, work = 0, contentBytes = 0;
  for (const tab of tabs) {
    const initialEntities = pathCount + textCount;
    const [w, h] = tab.sheet;
    if (Math.max(w, h) > limits.maxSheetMm) throw new CadPlotError("does_not_fit");
    const paper = readDxf(bytes, { paper: tab });
    if (paper.truncated) throw new CadPlotError("truncated");
    const turned = tab.rotation % 2 === 1;
    const sheet: [number, number] = turned ? [h, w] : [w, h];
    const pt = 72 / 25.4, unit = pt * tab.mmPerUnit;
    const [ox, oy] = tab.origin.map(v => v * pt);
    const media = [[unit, 0, 0, unit, ox, oy], [0, unit, -unit, 0, h * pt - oy, ox],
      [-unit, 0, 0, -unit, w * pt - ox, h * pt - oy], [0, -unit, unit, 0, oy, w * pt - ox]][tab.rotation];
    const out = ["q", media.map(n).join(" ") + " cm", "1 J 1 j"];
    const group = (name: string) => {
      let entry = layerRefs.get(name);
      if (!entry) {
        entry = { tag: "oc" + layerRefs.size, ref: doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFHexString.fromText(name) })) };
        layerRefs.set(name, entry);
      }
      out.push("/OC /" + entry.tag + " BDC");
    };
    const paint = (drawing: CadDrawing, frozen: readonly string[], scale: number, view?: CadViewport) => {
      const { paths, texts, layers } = drawing;
      const clip = { x0: -ox/unit, y0: -oy/unit, x1: (w*pt-ox)/unit, y1: (h*pt-oy)/unit };
      const matrix = view?.modelToPaper ?? IDENTITY;
      if (view) {
        const [x,y,width,height] = view.box;
        clip.x0 = Math.max(clip.x0,x); clip.y0 = Math.max(clip.y0,y);
        clip.x1 = Math.min(clip.x1,x+width); clip.y1 = Math.min(clip.y1,y+height);
      }
      if (clip.x1 <= clip.x0 || clip.y1 <= clip.y0) return;
      work += drawing.points.length / 2 + texts.length;
      if (work > 4_000_000) throw new CadPlotError("layout_limit");
      const hidden = new Set(frozen);
      const shown = (i: number) => layers[i].plot && (visible.get(layers[i].name) ?? layers[i].visible) && !hidden.has(layers[i].name);
      const gates = cadOpenGates(drawing, shown);
      const on = (index: number, gate: number) => shown(index) && (gate < 0 || gates[gate] === 1);
      out.push(n(0.5 / (unit * scale)) + " w");
      for (let i = 0; i < paths.count; i++) {
        if (!on(paths.layer[i], paths.gate[i]) || paths.size[i] < 2) continue;
        const filled = !!(paths.flags[i] & CAD_PATH_FILLED);
        let last = i;
        if (filled) while (last + 1 < paths.count && (paths.flags[last+1] & CAD_PATH_COMPOUND)) last++;
        if (!visibleCadPath(drawing,i,last,matrix,clip)) { i = last; continue; }
        group(layers[paths.layer[i]].name);
        out.push(pdfColor(paths.color[i], filled ? "rg" : "RG"), cadPdfPath(drawing, i, n, n, !filled));
        if (filled) {
          while (i + 1 < paths.count && (paths.flags[i + 1] & CAD_PATH_COMPOUND)) out.push(cadPdfPath(drawing, ++i, n, n, false));
          out.push("f*");
        }
        out.push("EMC");
        pathCount++;
      }
      for (const text of texts) {
        if (!on(text.layer, text.gate) || !(text.height > 0)) continue;
        const lines = cadTextLines(text.text), first = cadFirstBaseline(text, lines.length);
        const size = text.height / CAD_CAP_HEIGHT, wide = text.stretch ?? 1, cos = Math.cos(text.angle), sin = Math.sin(text.angle);
        group(layers[text.layer].name);
        out.push(pdfColor(text.color, "rg"));
        lines.forEach((value, i) => {
          const line = Array.from(value, c => glyphs.has(c.codePointAt(0)!) ? c : "?").join("");
          const width = font.widthOfTextAtSize(line, size) * wide;
          const dx = -text.align * width / 2, dy = first - i * text.height * CAD_LINE_SPACING;
          {
            const [a,b,c,d,e,f] = view?.modelToPaper ?? IDENTITY;
            const corners = [[0,-0.25],[0,1],[width,-0.25],[width,1]].map(([u,v]) => {
              const x = text.x + cos*(dx+u) - sin*(dy+v*text.height), y = text.y + sin*(dx+u) + cos*(dy+v*text.height);
              return [a*x+c*y+e, b*x+d*y+f];
            });
            if (corners.every(p => p[0] < clip.x0) || corners.every(p => p[0] > clip.x1)
                || corners.every(p => p[1] < clip.y0) || corners.every(p => p[1] > clip.y1)) return;
          }
          if (++textCount > limits.maxTexts) throw new CadPlotError("layout_limit");
          const matrix = [cos * wide, sin * wide, -sin, cos, text.x + cos * dx - sin * dy, text.y + sin * dx + cos * dy];
          out.push(`BT /F1 ${n(size)} Tf ${matrix.map(n).join(" ")} Tm ${font.encodeText(line)} Tj ET`);
        });
        out.push("EMC");
      }
    };
    const scales = new Set<number>();
    const zooms = new Set<number>();
    for (const view of tab.viewports) {
      out.push("q", view.box.map(n).join(" ") + " re W n", view.modelToPaper.map(n).join(" ") + " cm");
      const zoom = Math.hypot(view.modelToPaper[0], view.modelToPaper[1]);
      zooms.add(Number(zoom.toPrecision(8)));
      const metres = options.metresPerUnit === undefined ? model.units.metresPerUnit : options.metresPerUnit;
      if (metres) scales.add(Number((metres * 1000 / (zoom * tab.mmPerUnit)).toFixed(6)));
      paint(model, view.frozen, zoom, view);
      out.push("Q");
    }
    paint(paper, [], 1);
    if (pathCount + textCount === initialEntities) throw new CadPlotError("empty");
    out.push("Q");
    if (zooms.size > 1 || scales.size > 0) {
      const caption = (zooms.size > 1 ? "Échelles multiples CAO" : "Échelle CAO") + (scales.size ? " · " + [...scales].map(ratio => "1/" + ratio).join(", ") : "");
      out.push(`BT /F1 6 Tf 1 0 0 1 4 3 Tm ${font.encodeText(caption)} Tj ET`);
    }
    const content = out.join("\n");
    contentBytes += content.length;
    if (contentBytes > 96 * 1024 * 1024) throw new CadPlotError("layout_limit");
    const page = doc.addPage([sheet[0] * pt, sheet[1] * pt]);
    const properties = Object.fromEntries([...layerRefs.values()].map(layer => [layer.tag, layer.ref]));
    page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font.ref }, Properties: properties }));
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(content)));
    pages.push({ name: tab.name, sheet, scales: [...scales] });
  }
  const refs = [...layerRefs.values()].map(layer => layer.ref);
  doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: refs, D: { Order: refs, ON: refs } }));
  doc.setTitle(options.title ?? "Présentations"); doc.setProducer("MergeOne");
  if (options.date) { doc.setCreationDate(options.date); doc.setModificationDate(options.date); }
  const pdf = await doc.save();
  if (pdf.length > limits.maxBytes) throw new CadPlotError("too_large");
  return { bytes: pdf, denominator: null, scaleSource: "layout", sheet_mm: pages[0].sheet, otherScales: [], layoutPages: pages,
    layers: [...layerRefs.keys()], paths: pathCount, texts: textCount, omitted: { hatches: 0, texts: 0 } };
}
