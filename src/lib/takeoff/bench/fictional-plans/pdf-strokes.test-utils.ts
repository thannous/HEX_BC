import { inflateSync } from "node:zlib";

import { PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

// A second reading of a fictional PDF, for the proof that the truth of the generator is what its PDF draws (TI-747).
// It shares nothing with the vector reading (pdfjs) nor with the code that draws the sheets: pdf-lib opens the file,
// zlib inflates the content stream of the page, and the interpreter below follows the path and state operators to
// list every stroked segment with its colour and whether it is dashed, in points of the PDF (origin bottom left).

export type StrokedSegment = { x0: number; y0: number; x1: number; y1: number; color: string; width: number; dashed: boolean };

type Matrix = [number, number, number, number, number, number];
type State = { ctm: Matrix; color: string; width: number; dashed: boolean };

const TOKEN = /\((?:\\.|[^\\)])*\)|<[0-9a-fA-F\s]*>|\[|\]|\/[^\s/[\]()<>]+|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z*'"]+/g;

function hex(red: number, green: number, blue: number) {
  return `#${[red, green, blue].map((channel) => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** The content stream of the first page, inflated. */
async function pageContent(bytes: Uint8Array) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const contents = document.getPage(0).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((entry) => document.context.lookup(entry)) : [contents];
  return streams.map((stream) => {
    if (!(stream instanceof PDFRawStream)) throw new Error("The page has no content stream.");
    const deflated = stream.dict.get(PDFName.of("Filter")) === PDFName.of("FlateDecode");
    return Buffer.from(deflated ? inflateSync(stream.contents) : stream.contents).toString("latin1");
  }).join("\n");
}

/** Every stroked segment of the first page of a PDF, curves cut into 32 chords. */
export async function strokedSegments(bytes: Uint8Array): Promise<StrokedSegment[]> {
  const segments: StrokedSegment[] = [];
  const stack: State[] = [];
  let state: State = { ctm: [1, 0, 0, 1, 0, 0], color: "#000000", width: 1, dashed: false };
  let operands: Array<number | string> = [];
  let arrayLength: number | null = null;
  // The path under construction: its subpaths, and the one the next « l » or « c » continues.
  const path: { subpaths: Array<Array<[number, number]>>; current: Array<[number, number]> | null } = { subpaths: [], current: null };
  const numbers = (count: number) => {
    const values = operands.slice(-count);
    if (values.length !== count || values.some((value) => typeof value !== "number")) throw new Error(`An operator expected ${count} numbers.`);
    return values as number[];
  };
  const place = (x: number, y: number): [number, number] => [state.ctm[0] * x + state.ctm[2] * y + state.ctm[4], state.ctm[1] * x + state.ctm[3] * y + state.ctm[5]];
  const begin = (x: number, y: number) => {
    path.current = [place(x, y)];
    path.subpaths.push(path.current);
    return path.current;
  };
  const close = () => {
    if (path.current && path.current.length > 1) path.current.push(path.current[0]);
    path.current = null;
  };
  const stroke = () => {
    for (const subpath of path.subpaths) {
      for (let index = 1; index < subpath.length; index += 1) {
        segments.push({ x0: subpath[index - 1][0], y0: subpath[index - 1][1], x1: subpath[index][0], y1: subpath[index][1],
          color: state.color, width: state.width, dashed: state.dashed });
      }
    }
  };
  const endPath = () => {
    path.subpaths = [];
    path.current = null;
  };
  for (const token of (await pageContent(bytes)).match(TOKEN) ?? []) {
    if (token === "[") { arrayLength = 0; continue; }
    if (token === "]") { operands.push(`array:${arrayLength ?? 0}`); arrayLength = null; continue; }
    if (arrayLength !== null) { arrayLength += 1; continue; }
    if (/^[-+.\d]/.test(token)) { operands.push(Number(token)); continue; }
    if (/^[(<\/]/.test(token)) { operands.push(token); continue; }
    switch (token) {
      case "q": stack.push({ ...state, ctm: [...state.ctm] }); break;
      case "Q": state = stack.pop() ?? state; break;
      case "cm": {
        const [a, b, c, d, e, f] = numbers(6), m = state.ctm;
        state.ctm = [a * m[0] + b * m[2], a * m[1] + b * m[3], c * m[0] + d * m[2], c * m[1] + d * m[3], e * m[0] + f * m[2] + m[4], e * m[1] + f * m[3] + m[5]];
        break;
      }
      case "w": [state.width] = numbers(1); break;
      case "d": state.dashed = operands.at(-2) !== "array:0"; break;
      case "RG": { const [red, green, blue] = numbers(3); state.color = hex(red, green, blue); break; }
      case "G": { const [grey] = numbers(1); state.color = hex(grey, grey, grey); break; }
      case "m": { const [x, y] = numbers(2); begin(x, y); break; }
      case "l": { const [x, y] = numbers(2); if (path.current) path.current.push(place(x, y)); else begin(x, y); break; }
      case "c": {
        const [x1, y1, x2, y2, x3, y3] = numbers(6);
        const current = path.current;
        if (!current) throw new Error("A curve has no starting point.");
        const [p0, p1, p2, p3] = [current[current.length - 1], place(x1, y1), place(x2, y2), place(x3, y3)];
        for (let step = 1; step <= 32; step += 1) {
          const t = step / 32, u = 1 - t;
          current.push([u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0],
            u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1]]);
        }
        break;
      }
      case "re": {
        const [x, y, width, height] = numbers(4);
        const rectangle = begin(x, y);
        for (const [cornerX, cornerY] of [[x + width, y], [x + width, y + height], [x, y + height]]) rectangle.push(place(cornerX, cornerY));
        close();
        break;
      }
      case "h": close(); break;
      case "S": stroke(); endPath(); break;
      case "s": close(); stroke(); endPath(); break;
      case "B": case "B*": stroke(); endPath(); break;
      case "b": case "b*": close(); stroke(); endPath(); break;
      case "f": case "F": case "f*": case "n": endPath(); break;
      default: break;
    }
    operands = [];
  }
  return segments;
}
