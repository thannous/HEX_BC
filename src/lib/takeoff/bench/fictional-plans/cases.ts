import {
  drawAxis, drawPipe, drawPipeTags, seededRandom, tint, toPaper, type Pipe, type PipeStyle, type PlanView, type Random,
} from "@/lib/takeoff/bench/fictional-plans/model";
import { PT_PER_MM, type Pt, type Sheet, type Stroke } from "@/lib/takeoff/bench/fictional-plans/sheet";

// The sheets of the fictional plumbing set (TI-747). Each sheet is the witness sheet with one thing changed, so that
// a length read wrong on it names its cause: the witness draws three networks the plainest way (one stroke each, a
// legend of codes, a title-block scale and a control dimension). Every sheet of a seed draws the same three networks
// as its witness, from the same draw; what a case adds comes from a draw of its own. Pipes of two networks may cross,
// but none ends on or runs along a pipe of another network, unless the case says so (`connects`). Every name, room,
// label and shape is invented here; nothing comes from a real plan.

export type FictionalCase = {
  /** Stable name of the case, used by the tests and the published table. */
  slug: string;
  title: string;
  /** What the sheet changes from the witness, in one sentence. */
  isolates: string;
  level: string;
  views: PlanView[];
  pipes: Pipe[];
  /** What the sheet draws beside its pipes that is no pipe at all, by the colours of its strokes: never to be measured. */
  decoys?: Array<{ name: string; colors: string[] }>;
  draw: (sheet: Sheet) => void;
};

const INK = "#1c1c1c";
const WALL = "#8f8f8f";
const THIN: Stroke = { color: INK, width: 0.4 };
const NETWORK_COLORS = { EF: "#2176d2", ECS: "#d93a2b", EU: "#8c5a2e" } as const;
const LEGEND = {
  EF: { code: "EF", description: "Eau froide" }, ECS: { code: "ECS", description: "Eau chaude sanitaire" }, EU: { code: "EU", description: "Eaux usées" },
} as const;

/** The building every sheet draws: 26 m by 18 m, a corridor between two rows of rooms. */
const BUILDING = { width: 26, depth: 18 } as const;
const ROOMS: ReadonlyArray<{ name: string; at: Pt }> = [
  { name: "LOCAL TECHNIQUE", at: [3, 0.5] }, { name: "SANITAIRES A", at: [9.5, 0.5] }, { name: "SANITAIRES B", at: [16.5, 0.5] },
  { name: "RANGEMENT", at: [23, 6.9] }, { name: "ATELIER", at: [4, 16.9] }, { name: "SALLE COMMUNE", at: [12.5, 16.9] },
  { name: "OFFICE", at: [21.5, 16.9] }, { name: "CIRCULATION", at: [23.5, 9.5] },
];
const PARTITIONS: ReadonlyArray<[Pt, Pt]> = [
  [[0, 8], [26, 8]], [[0, 10], [26, 10]], [[6, 0], [6, 8]], [[13, 0], [13, 8]], [[20, 0], [20, 8]], [[8, 10], [8, 18]], [[17, 10], [17, 18]],
];

const PLAN_VIEW: PlanView = { name: "plan", scale: 100, origin: [40, 72], frame: [22, 52, 304, 256] };

function drawBuilding(sheet: Sheet, view: PlanView, building: { width: number; depth: number } = BUILDING,
  partitions: ReadonlyArray<[Pt, Pt]> = PARTITIONS, rooms: ReadonlyArray<{ name: string; at: Pt }> = ROOMS) {
  const wall: Stroke = { color: WALL, width: 0.9 };
  const corner = (x: number, y: number) => toPaper(view, [x, y]);
  for (const inset of [0, 0.2]) {
    sheet.polygon([corner(-inset, -inset), corner(building.width + inset, -inset), corner(building.width + inset, building.depth + inset),
      corner(-inset, building.depth + inset)], { stroke: wall });
  }
  sheet.polylines(partitions.map(([from, to]) => [toPaper(view, from), toPaper(view, to)]), { color: WALL, width: 0.6 });
  for (const room of rooms) sheet.text(room.name, toPaper(view, room.at), 6.5, { color: "#6f6f6f", align: "center" });
}

/** A dimension between two points of a view: its line, a tick at each end, the extension lines, and the value above. */
function drawDimension(sheet: Sheet, view: PlanView, from: Pt, to: Pt, value: string) {
  const a = toPaper(view, from), b = toPaper(view, to);
  sheet.line(a, b, THIN);
  for (const [x, y] of [a, b]) {
    sheet.line([x - 1.2, y - 1.2], [x + 1.2, y + 1.2], THIN);
    sheet.line([x, y - 2.5], [x, y + 6], { color: INK, width: 0.25 });
  }
  sheet.text(value, [(a[0] + b[0]) / 2, a[1] + 0.9], 7, { align: "center" });
}

type LegendRow = { code: string; description: string; color: string; width: number; style: PipeStyle };

/**
 * The legend. « code_first »: on each row a code alone, then its sample, then what the code means. « sample_first »:
 * the sample, then the meaning with its code in brackets, as many legends are drawn.
 */
function drawLegend(sheet: Sheet, rows: readonly LegendRow[], layout: "code_first" | "sample_first" = "code_first",
  sample: (row: LegendRow, draw: () => void) => void = (_row, draw) => draw()) {
  const left = 316, right = 406, top = 262;
  const bottom = top - 14 - rows.length * 9;
  sheet.rectangle(left, bottom, right - left, top - bottom, { stroke: THIN });
  sheet.text("LÉGENDE DES RÉSEAUX", [left + 5, top - 8], 8.5, { bold: true });
  rows.forEach((row, index) => {
    const baseline = top - 19 - index * 9;
    const y = baseline + (0.36 * 8) / PT_PER_MM;
    if (layout === "code_first") {
      sheet.text(row.code, [left + 5, baseline], 8, { bold: true });
      sample(row, () => drawAxis(sheet, [[left + 23, y], [left + 43, y]], row));
      sheet.text(row.description, [left + 47, baseline], 7.5);
    } else {
      sample(row, () => drawAxis(sheet, [[left + 5, y], [left + 25, y]], row));
      sheet.text(`${row.description} (${row.code})`, [left + 30, baseline], 7.5);
    }
  });
}

type TitleBlock = { sheet: string; title: string; level: string; scale?: number };

/** The frame of the sheet, its heading and its title block (cartouche) with the scale and the paper format. */
function drawFrame(sheet: Sheet, block: TitleBlock) {
  sheet.rectangle(8, 8, sheet.width - 16, sheet.height - 16, { stroke: { color: INK, width: 0.7 } });
  sheet.text("PLOMBERIE · PLAN DES RÉSEAUX", [14, 279], 13, { bold: true });
  sheet.text(`Bâtiment fictif · ${block.title}`, [14, 272.5], 9);
  sheet.text("Plan fictif généré pour les essais du métré. Aucune donnée réelle.", [14, 267.5], 7, { color: "#6f6f6f" });
  const left = 296, bottom = 12, width = 110, height = 34;
  sheet.rectangle(left, bottom, width, height, { stroke: THIN });
  sheet.line([left, bottom + 22], [left + width, bottom + 22], THIN);
  sheet.line([left, bottom + 11], [left + width, bottom + 11], THIN);
  sheet.line([left + 55, bottom], [left + 55, bottom + 22], THIN);
  sheet.text("MERGEONE · JEU FICTIF", [left + 4, bottom + 29], 9, { bold: true });
  sheet.text(`Lot plomberie · ${block.title}`, [left + 4, bottom + 24.5], 7.5);
  sheet.text(`Niveau ${block.level}`, [left + 4, bottom + 14.5], 8);
  sheet.text(`Échelle 1/${block.scale ?? 100}`, [left + 59, bottom + 14.5], 8, { bold: true });
  sheet.text("Format A3", [left + 4, bottom + 3.5], 8);
  sheet.text(`Planche ${block.sheet} · Indice A`, [left + 59, bottom + 3.5], 8);
}

/** One legend row per legend entry of the pipes, in their order, each drawn as its pipe is. */
function legendRows(pipes: readonly Pipe[]): LegendRow[] {
  const rows = new Map<string, LegendRow>();
  for (const pipe of pipes) {
    if (!rows.has(pipe.legend.code)) rows.set(pipe.legend.code, { ...pipe.legend, color: pipe.color, width: pipe.width, style: pipe.style });
  }
  return [...rows.values()];
}

/**
 * The three networks of the witness sheet, drawn by `random` inside fixed lanes: cold water and hot water along the
 * corridor with their drops to the sanitary rooms, waste water as a collector with a 45° offset and its branches.
 * The lanes keep every end of a pipe 0.3 m at least from the pipes of the other networks: the cold water riser to the
 * office stops short of the end of the hot water main, the branches of the sanitary rooms pass over the waste water
 * branches, and the drops to the plant room stop above the collector.
 */
function witnessPipes(random: Random, view = PLAN_VIEW.name): { EF: Pipe; ECS: Pipe; EU: Pipe } {
  const xa = random.between(7.5, 9, 0.1), ya = random.between(5.2, 6.2, 0.1), da = random.between(1.5, 3, 0.1);
  const xb = random.between(14.5, 16, 0.1), yb = random.between(3, 5, 0.1);
  const xc = random.between(19, 20.2, 0.1), yc = random.between(12.5, 15.5, 0.1);
  const efEnd = random.between(22, 24.5, 0.1), ecsEnd = random.between(20.6, 22, 0.1), start = random.between(2.8, 3.5, 0.1);
  const knee = random.between(11, 12.5, 0.1);
  const drains = [random.between(6.6, 7, 0.1), random.between(10.4, 11, 0.1), random.between(13.6, 14, 0.1), random.between(17.4, 18.2, 0.1)];
  const tops = drains.map(() => random.between(3.6, 4.6, 0.1));
  return {
    EF: {
      label: "EF - cuivre DN 22", key: { network: "EF", material: "cuivre", dn: 22 }, legend: LEGEND.EF, color: NETWORK_COLORS.EF, width: 1.4, style: "solid", view,
      runs: [
        [[1.2, start], [1.2, 8.6], [efEnd, 8.6]],
        [[xa, 8.6], [xa, ya], [xa + da, ya]],
        [[xb, 8.6], [xb, yb]],
        [[xc, 8.6], [xc, yc]],
      ],
      tags: [{ kind: "inline", at: [11.8, 8.6], side: -1 }, { kind: "leader", to: [xb, 6.4], text: [xb - 3.6, 7.1] }],
    },
    ECS: {
      label: "ECS - cuivre DN 16", key: { network: "ECS", material: "cuivre", dn: 16 }, legend: LEGEND.ECS, color: NETWORK_COLORS.ECS, width: 1.4, style: "solid", view,
      runs: [
        [[2, start], [2, 9.2], [ecsEnd, 9.2]],
        [[xa + 0.6, 9.2], [xa + 0.6, ya + 0.6], [xa + da + 0.2, ya + 0.6]],
        [[xb + 0.6, 9.2], [xb + 0.6, yb + 0.5]],
      ],
      tags: [{ kind: "inline", at: [12.3, 9.2], side: 1 }, { kind: "leader", to: [xb + 0.6, 6.8], text: [xb + 1.5, 7.1] }],
    },
    EU: {
      label: "EU - PVC DN 100", key: { network: "EU", material: "pvc", dn: 100 }, legend: LEGEND.EU, color: NETWORK_COLORS.EU, width: 2, style: "solid", view,
      runs: [
        [[24.6, 1.4], [knee + 1, 1.4], [knee, 2.4], [-1.5, 2.4]],
        ...drains.map((x, index): Pt[] => [[x, x > knee + 1 ? 1.4 : 2.4], [x, tops[index]]]),
      ],
      tags: [{ kind: "inline", at: [21.3, 1.4], side: 1 }, { kind: "leader", to: [drains[0], 3.5], text: [drains[0] - 3.6, 4.4] }],
    },
  };
}

function drawPlan(sheet: Sheet, view: PlanView, pipes: readonly Pipe[]) {
  drawBuilding(sheet, view);
  for (const pipe of pipes) if (pipe.view === view.name) drawPipe(sheet, view, pipe);
  for (const pipe of pipes) if (pipe.view === view.name) drawPipeTags(sheet, view, pipe);
}

/** The control dimension of the plan: the 26 m of the building, under it. */
function drawControlDimension(sheet: Sheet) {
  drawDimension(sheet, PLAN_VIEW, [0, -1.6], [BUILDING.width, -1.6], "26,00");
}

/** A sheet that is the witness but for its pipes, its legend layout, and what `before` and `after` draw under and over the plan. */
function witnessSheet(input: {
  slug: string; sheet: string; title: string; level: string; isolates: string; pipes: Pipe[];
  legend?: "code_first" | "sample_first"; before?: (sheet: Sheet) => void; after?: (sheet: Sheet) => void;
}): FictionalCase {
  const { pipes } = input;
  return {
    slug: input.slug, title: input.title, level: input.level, isolates: input.isolates, views: [PLAN_VIEW], pipes,
    draw: (sheet) => {
      drawFrame(sheet, { sheet: input.sheet, title: input.title, level: input.level });
      input.before?.(sheet);
      drawPlan(sheet, PLAN_VIEW, pipes);
      drawControlDimension(sheet);
      drawLegend(sheet, legendRows(pipes), input.legend);
      input.after?.(sheet);
    },
  };
}

/** What a case is built from: the witness's networks (a fresh copy, the same for every sheet of a seed), and its own draw. */
type CaseInput = { networks: () => ReturnType<typeof witnessPipes>; random: Random };

function witness({ networks }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  return witnessSheet({
    slug: "temoin", sheet: "PF-01", title: "Planche témoin", level: "RDC", pipes: [EF, ECS, EU],
    isolates: "Rien : trois réseaux d’un seul trait, une légende de codes, une échelle de cartouche et une cote de contrôle.",
  });
}

/** A graduated scale bar under the legend: 6 m at 1/100, a tick and its value every 2 m. */
function drawScaleBar(sheet: Sheet) {
  const left = 326, y = 204;
  sheet.line([left, y], [left + 60, y], THIN);
  for (const metres of [0, 2, 4, 6]) {
    const x = left + metres * 10;
    sheet.line([x, y - 1.1], [x, y + 1.1], THIN);
    sheet.text(`${metres} m`, [x, y - 4.2], 8, { align: "center" });
  }
}

function scaleBar({ networks }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  return witnessSheet({
    slug: "barre-graduee", sheet: "PF-02", title: "Barre d’échelle graduée", level: "R+1", pipes: [EF, ECS, EU],
    isolates: "Une barre d’échelle graduée (0, 2, 4 et 6 m) s’ajoute à l’échelle du cartouche et à la cote de contrôle.",
    after: drawScaleBar,
  });
}

function outlineAndFill({ networks }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  return witnessSheet({
    slug: "contour-et-remplissage", sheet: "PF-03", title: "Conduites en contour et remplissage", level: "R+2",
    pipes: [{ ...EF, style: "cased", width: 2.4 }, { ...ECS, style: "edges_and_core", width: 3 }, { ...EU, style: "outline_and_fill", width: PT_PER_MM }],
    isolates: "Chaque conduite est dessinée par deux tracés : EF d’un trait recouvert d’un trait plus clair, ECS de deux bords autour d’une âme teintée, "
      + "EU d’un contour fermé sur un polygone rempli, large de 100 mm à l’échelle.",
  });
}

function dashed({ networks }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  return witnessSheet({
    slug: "pointilles", sheet: "PF-04", title: "Traits pointillés", level: "R+3",
    pipes: [{ ...EF, style: "pdf_dash" }, { ...ECS, style: "drawn_dash" }, EU],
    isolates: "EF est tracée avec le motif de tirets du PDF, ECS en tirets dessinés un par un (3,2 mm tracés, 1,6 mm blancs) ; EU reste d’un seul trait.",
  });
}

const DETAIL_VIEW: PlanView = { name: "détail A", scale: 50, origin: [322, 66], frame: [314, 50, 406, 204] };
/** The part of the plan the detail draws: 4 m by 6 m of the workshop, left blank on the plan. */
const DETAIL_ZONE = { x: 2, y: 10.5, width: 4, depth: 6 } as const;

function twoScales({ networks, random }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  const top = DETAIL_ZONE.y;
  // On the plan, each network reaches the edge of the zone the detail draws; the waste water passes left of its label.
  EF.runs.push([[4.4, 8.6], [4.4, top]]);
  ECS.runs.push([[5, 9.2], [5, top]]);
  EU.runs.push([[2.6, 2.4], [2.6, top]]);
  const e1 = random.between(0.8, 1.2, 0.05), e2 = random.between(4.2, 5.4, 0.05), e3 = random.between(2, 2.4, 0.05);
  const c2 = random.between(4.2, 5, 0.05), u1 = random.between(4.5, 5.5, 0.05), u2 = random.between(2.2, 2.8, 0.05), u3 = random.between(3.4, 4, 0.05);
  const view = DETAIL_VIEW.name;
  const detail: Pipe[] = [
    { label: "EF - cuivre DN 16", key: { network: "EF", material: "cuivre", dn: 16 }, legend: LEGEND.EF, color: NETWORK_COLORS.EF, width: 1.4, style: "solid", view,
      runs: [[[2.4, 0], [2.4, e1], [0.5, e1], [0.5, e2]], [[0.5, e3], [1.5, e3]]], tags: [{ kind: "inline", at: [0.5, (e1 + e2) / 2 + 0.3], side: -1, vertical: true }] },
    { label: "ECS - cuivre DN 12", key: { network: "ECS", material: "cuivre", dn: 12 }, legend: LEGEND.ECS, color: NETWORK_COLORS.ECS, width: 1.4, style: "solid", view,
      runs: [[[3, 0], [3, e1 + 0.5], [0.9, e1 + 0.5], [0.9, c2]]], tags: [{ kind: "inline", at: [0.9, c2 - 0.6], side: 1, vertical: true }] },
    { label: "EU - PVC DN 40", key: { network: "EU", material: "pvc", dn: 40 }, legend: LEGEND.EU, color: NETWORK_COLORS.EU, width: 2, style: "solid", view,
      runs: [[[1.2, 0], [1.2, 0.4], [3.6, 0.4], [3.6, u1]], [[3.6, u2], [2.6, u2]], [[3.6, u3], [2.6, u3]]], tags: [{ kind: "inline", at: [3.6, u1 - 0.7], side: 1, vertical: true }] },
  ];
  const pipes = [EF, ECS, EU, ...detail];
  return {
    slug: "deux-echelles", title: "Deux échelles sur une planche", level: "R+4", views: [PLAN_VIEW, DETAIL_VIEW], pipes,
    isolates: "Le plan est au 1/100 et un détail encadré au 1/50 dessine une zone laissée vide sur le plan ; chaque zone porte son échelle et sa cote.",
    draw: (sheet) => {
      drawFrame(sheet, { sheet: "PF-05", title: "Deux échelles sur une planche", level: "R+4" });
      drawPlan(sheet, PLAN_VIEW, pipes);
      const zone = [[DETAIL_ZONE.x, top], [DETAIL_ZONE.x + DETAIL_ZONE.width, top], [DETAIL_ZONE.x + DETAIL_ZONE.width, top + DETAIL_ZONE.depth],
        [DETAIL_ZONE.x, top + DETAIL_ZONE.depth]] as const;
      sheet.polygon(zone.map((corner) => toPaper(PLAN_VIEW, corner)), { stroke: { color: INK, width: 0.5, dash: [4, 2] } });
      sheet.text("Voir détail A", toPaper(PLAN_VIEW, [DETAIL_ZONE.x + DETAIL_ZONE.width / 2, top + DETAIL_ZONE.depth / 2]), 7.5, { align: "center" });
      drawControlDimension(sheet);
      drawLegend(sheet, legendRows(pipes));
      const [x0, y0, x1, y1] = DETAIL_VIEW.frame;
      sheet.rectangle(x0, y0, x1 - x0, y1 - y0, { stroke: { color: INK, width: 0.6 } });
      sheet.text("DÉTAIL A · Échelle 1/50", [x0 + 4, y1 - 7], 8.5, { bold: true });
      drawBuilding(sheet, DETAIL_VIEW, DETAIL_ZONE, [], []);
      // Sanitary appliances at the ends of the branches, as the background of the detail.
      for (const y of [u2, u3]) sheet.rectangle(...toPaper(DETAIL_VIEW, [1.9, y - 0.25]), 14, 10, { stroke: { color: WALL, width: 0.5 } });
      sheet.rectangle(...toPaper(DETAIL_VIEW, [1.5, e3 - 0.2]), 10, 8, { stroke: { color: WALL, width: 0.5 } });
      for (const pipe of detail) drawPipe(sheet, DETAIL_VIEW, pipe);
      for (const pipe of detail) drawPipeTags(sheet, DETAIL_VIEW, pipe);
      drawDimension(sheet, DETAIL_VIEW, [0, -0.45], [DETAIL_ZONE.width, -0.45], "4,00");
    },
  };
}

function outOfList({ networks, random }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  const rise = random.between(12.5, 14, 0.1), reach = random.between(13, 15.5, 0.1);
  const mixed: Pipe = {
    label: "EM - PER DN 16", key: null, expected: "à revoir : « eau mitigée » n’est aucun réseau de la liste, aucune longueur ne doit lui être donnée",
    legend: { code: "EM", description: "Eau mitigée" }, color: "#8e44ad", width: 1.4, style: "solid", view: PLAN_VIEW.name,
    runs: [[[10.5, 9.6], [10.5, rise], [reach, rise], [reach, 16.2]]],
    tags: [{ kind: "leader", to: [10.5, 11.6], text: [11.3, 11.2] }, { kind: "leader", to: [reach, 15.2], text: [reach - 3.4, 15.6] }],
  };
  return witnessSheet({
    slug: "hors-liste", sheet: "PF-06", title: "Réseau hors liste", level: "R+5", pipes: [EF, ECS, EU, mixed],
    isolates: "Un quatrième réseau, « eau mitigée » (EM), figure en légende et sur le plan : il n’est aucun réseau de la liste du métré.",
  });
}

/** How far from the axis of the hot water main the mixed water pipe runs: 12 cm, 3.4 pt on paper at 1/100. */
const ALONG_OFFSET_M = 0.12;

function outOfListAlong({ networks, random }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  // The hot water label goes under its pipe: the mixed water runs above it.
  ECS.tags[0] = { kind: "inline", at: [5.6, 9.2], side: -1 };
  const y = 9.2 + ALONG_OFFSET_M, from = random.between(3, 4.5, 0.1), to = random.between(16, 18.4, 0.1), rise = random.between(11.2, 12.4, 0.1);
  const mixed: Pipe = {
    label: "EM - PER DN 16", key: null,
    expected: "à revoir : « eau mitigée » n’est aucun réseau de la liste ; le long de l’eau chaude, elle ne prend ni sa famille ni aucune longueur",
    legend: { code: "EM", description: "Eau mitigée" }, color: "#e67e22", width: 1.4, style: "cased", view: PLAN_VIEW.name, connects: [ECS.label],
    runs: [[[from, y], [to, y], [to, rise]]],
    // No label on the plan: the legend alone names it.
    tags: [],
  };
  return witnessSheet({
    slug: "hors-liste-le-long", sheet: "PF-12", title: "Réseau hors liste le long d’un réseau", level: "R+11", pipes: [EF, ECS, EU, mixed],
    isolates: "L’« eau mitigée » (EM), hors de la liste du métré, longe l’eau chaude à 12 cm, d’un trait recouvert d’un trait plus clair ; "
      + "aucun libellé ne la désigne sur le plan, seule la légende la nomme.",
  });
}

const AXIS: Stroke = { color: "#ff00ff", width: 0.35, dash: [14, 3, 2, 3] };
const DUCT: Stroke = { color: "#2e9d5b", width: 0.6 };
const HATCH: Stroke = { color: "#a6a6a6", width: 0.25 };
const SLAB_EDGE: Stroke = { color: "#4a4a4a", width: 0.3 };

function decoys({ networks, random }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  // The hot water label goes under its pipe: the air duct runs above it.
  ECS.tags[0] = { kind: "inline", at: [5.6, 9.2], side: -1 };
  const existing: Pipe = {
    label: "EF existant conservé", key: null, expected: "non mesuré : réseau existant, d’une teinte plus claire que l’eau froide du projet",
    legend: { code: "EF exist.", description: "Eau froide existante" }, color: tint(NETWORK_COLORS.EF, 0.5), width: 1.1, style: "solid", view: PLAN_VIEW.name,
    runs: [[[25.3, random.between(2, 3, 0.1)], [25.3, 16.1], [random.between(18.2, 18.6, 0.1), 16.1]]],
    tags: [{ kind: "inline", at: [25.3, 12.6], side: 1, vertical: true }],
  };
  const at = (x: number, y: number) => toPaper(PLAN_VIEW, [x, y]);
  return {
    decoys: [
      { name: "axes de trame", colors: [AXIS.color] }, { name: "traits de fond (hachures, bord de dalle)", colors: [HATCH.color, SLAB_EDGE.color] },
      { name: "gaine d’air", colors: [DUCT.color] },
    ],
    ...witnessSheet({
      slug: "leurres", sheet: "PF-07", title: "Leurres à ne pas mesurer", level: "R+6", pipes: [EF, ECS, EU, existing],
      isolates: "Autour des trois réseaux : axes de trame, traits de fond, gaine d’air le long de l’eau chaude, eau froide existante d’une teinte plus claire, "
        + "exemplaires de légende.",
      before: (sheet) => {
        // Background: hatching of the plant room and a slab edge along the collector.
        sheet.polylines(Array.from({ length: 11 }, (_, index): Pt[] => [at(0.2, 0.4 + index * 0.7), at(0.2 + Math.min(5.6, 7.4 - index * 0.7), Math.min(7.8, 0.4 + index * 0.7 + 5.6))]),
          HATCH);
        sheet.line(at(14, 1.22), at(24, 1.22), SLAB_EDGE);
        // Grid axes on the walls, each with its bubble.
        for (const [index, x] of [6, 13, 20].entries()) {
          sheet.line(at(x, -1.2), at(x, 19), AXIS);
          sheet.circle(at(x, 19.3), 3, { color: AXIS.color, width: 0.35 });
          sheet.text("ABC"[index], [at(x, 19.3)[0], at(x, 19.3)[1] - 1], 8, { align: "center" });
        }
        for (const [index, y] of [8, 10].entries()) {
          sheet.line(at(-1.2, y), at(27.6, y), AXIS);
          sheet.circle(at(27.9, y), 3, { color: AXIS.color, width: 0.35 });
          sheet.text("DE"[index], [at(27.9, y)[0], at(27.9, y)[1] - 1], 8, { align: "center" });
        }
      },
      after: (sheet) => {
        // An air duct along the corridor, 0.3 m above the hot water main: two edges, its joints and its name.
        sheet.polylines([[at(0.5, 9.5), at(21.5, 9.5)], [at(0.5, 9.9), at(21.5, 9.9)], [at(0.5, 9.5), at(0.5, 9.9)], [at(21.5, 9.5), at(21.5, 9.9)],
          ...[6.5, 12.5, 18.5].map((x): Pt[] => [at(x, 9.5), at(x, 9.9)])], DUCT);
        sheet.text("Gaine VMC 400x200", at(15.5, 9.62), 6, { color: DUCT.color, align: "center" });
      },
    }),
  };
}

function sampleFirstLegend({ networks }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  return witnessSheet({
    slug: "legende-echantillon-avant", sheet: "PF-08", title: "Légende à échantillon avant le libellé", level: "R+7", pipes: [EF, ECS, EU], legend: "sample_first",
    isolates: "La légende dessine l’échantillon avant son libellé écrit en toutes lettres, le code entre parenthèses (« Eau froide (EF) »), au lieu d’un code seul suivi de son échantillon.",
  });
}

function sharedTint({ networks, random }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  const end = ECS.runs[0][2][0], drop = ECS.runs[2][0][0] + 0.35;
  // The hot water label goes under its pipe: the return loop runs above it.
  ECS.tags[0] = { kind: "inline", at: [5.6, 9.2], side: -1 };
  const loop: Pipe = {
    label: "RECS - cuivre DN 12", key: { network: "RECS", material: "cuivre", dn: 12 }, legend: { code: "RECS", description: "Bouclage d’eau chaude" },
    color: NETWORK_COLORS.ECS, width: 1.4, style: "pdf_dash", view: PLAN_VIEW.name, connects: [ECS.label],
    // The loop leaves the end of the hot water main and comes back along it to the plant room.
    runs: [[[end, 9.2], [end, 9.55], [2.6, 9.55], [2.6, random.between(3.2, 4.2, 0.1)]], [[drop, 9.55], [drop, random.between(7.3, 7.7, 0.1)]]],
    tags: [{ kind: "inline", at: [12.3, 9.55], side: 1 }, { kind: "inline", at: [2.6, 6], side: 1, vertical: true }],
  };
  return witnessSheet({
    slug: "bouclage-meme-teinte", sheet: "PF-09", title: "Bouclage en tirets de la même teinte", level: "R+8", pipes: [EF, ECS, loop, EU],
    isolates: "Le bouclage (RECS) est tracé dans la teinte de l’eau chaude, en tirets du PDF : seuls le tiret, la légende et les libellés distinguent les deux réseaux, "
      + "raccordés au bout de la conduite.",
  });
}

function layered({ networks }: CaseInput): FictionalCase {
  const { EF, ECS, EU } = networks();
  const pipes = [EF, ECS, EU];
  const layerOf = (code: string) => `PLB-${code}`;
  return {
    slug: "calques", title: "Plan à calques", level: "R+9", views: [PLAN_VIEW], pipes,
    isolates: "Le même dessin est porté par des calques nommés (PLB-EF, PLB-ECS, PLB-EU, ARCHI-MURS, COTATION, PLB-TEXTE, CARTOUCHE), les échantillons de "
      + "légende sur le calque de leur réseau.",
    draw: (sheet) => {
      sheet.layer("CARTOUCHE", () => drawFrame(sheet, { sheet: "PF-10", title: "Plan à calques", level: "R+9" }));
      sheet.layer("ARCHI-MURS", () => drawBuilding(sheet, PLAN_VIEW));
      for (const pipe of pipes) sheet.layer(layerOf(pipe.legend.code), () => drawPipe(sheet, PLAN_VIEW, pipe));
      sheet.layer("PLB-TEXTE", () => pipes.forEach((pipe) => drawPipeTags(sheet, PLAN_VIEW, pipe)));
      sheet.layer("COTATION", () => drawControlDimension(sheet));
      sheet.layer("CARTOUCHE", () => drawLegend(sheet, legendRows(pipes), "code_first", (row, draw) => sheet.layer(layerOf(row.code), draw)));
    },
  };
}

// Separate single-scale witness. Its independent supply and return run next to each other;
// a smaller insulated branch has the same supply legend entry as the main.
function insulatedPipes(): FictionalCase {
  const view: PlanView = { name: "plan", scale: 50, origin: [36, 76], frame: [24, 55, 304, 255] };
  const level = "R+10", title = "Distribution calorifugée";
  const supply = { code: "EG-A", description: "Eau glacée aller" };
  const main: Pipe = {
    view: view.name, style: "insulated_five_strokes", color: "#3265ba", width: 108 * PT_PER_MM / view.scale,
    label: "EG-A - inox 316L DN 108", key: { network: "CHW-S", material: "inox-316l", dn: 108 }, legend: supply,
    runs: [[[1, 2], [1, 4], [11, 4], [11, 7]], [[8, 4], [8, 6]]],
    tags: [{ kind: "leader", to: [1, 2.8], text: [1.45, 0.65] }, { kind: "inline", at: [11, 6], side: -1, vertical: true }],
  };
  const returning: Pipe = {
    view: view.name, style: "insulated_five_strokes", color: "#477a40", width: 54 * PT_PER_MM / view.scale,
    label: "EG-R - inox 316L DN 54", key: { network: "CHW-R", material: "inox-316l", dn: 54 },
    legend: { code: "EG-R", description: "Eau glacée retour" },
    runs: [[[0.75, 2], [0.75, 4.2], [10.75, 4.2], [10.75, 7]]],
    tags: [{ kind: "inline", at: [3, 4.2], side: 1 }],
  };
  const smaller: Pipe = { ...main, width: 28 * PT_PER_MM / view.scale, label: "EG-A - inox 316L DN 28",
    key: { network: "CHW-S", material: "inox-316l", dn: 28 },
    runs: [[[2, 1.5], [2, 3.78], [7, 3.78], [7, 2.4]]],
    tags: [{ kind: "leader", to: [4, 3.78], text: [4.1, 2.8] }],
  };
  const pipes = [main, returning, smaller];
  return {
    slug: "tubes-calorifuges", title, level, views: [view], pipes,
    isolates: "Cinq traits par tube au 1/50 : axe, deux parois, deux bords de calorifuge. Trois diamètres, coudes, piquage et conduites voisines.",
    draw: sheet => {
      drawFrame(sheet, { sheet: "PF-11", title, level, scale: view.scale });
      drawBuilding(sheet, view, { width: 13, depth: 8 }, [], []);
      for (const pipe of pipes) drawPipe(sheet, view, pipe);
      for (const pipe of pipes) drawPipeTags(sheet, view, pipe);
      drawDimension(sheet, view, [0, -0.65], [13, -0.65], "13,00");
      drawLegend(sheet, legendRows(pipes).map(row => ({ ...row, style: "solid", width: 1 })));
    },
  };
}

/** Variations of the original witness, with the same networks for a given seed. */
export function witnessCases(seed: number): FictionalCase[] {
  const builders = [witness, scaleBar, outlineAndFill, dashed, twoScales, outOfList, decoys, sampleFirstLegend, sharedTint, layered];
  // The networks of every sheet come from one draw; what a case adds, from its own: adding a sheet moves nothing else.
  const networks = () => witnessPipes(seededRandom(seed * 1000));
  return builders.map((build, index) => build({ networks, random: seededRandom(seed * 1000 + 1 + index) }));
}

/** Stable document order. The independent single-scale witness follows the original sheets; a later sheet follows it, with a draw of its own. */
export function fictionalCases(seed: number): FictionalCase[] {
  const networks = () => witnessPipes(seededRandom(seed * 1000));
  return [...witnessCases(seed), insulatedPipes(), outOfListAlong({ networks, random: seededRandom(seed * 1000 + 12) })];
}
