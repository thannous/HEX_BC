import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { alignRevision, inspectRevisionInk, revisionFrame } from './plan-revision-overlay';
import { suggestRevisionRegistration } from './revision-registration-fit';
import type { Affine } from '../cad/geometry';

const identity: Affine = [1,0,0,1,0,0];
const width = 1800, height = 1200;

function drawing(scan: boolean, matrix: Affine, added = false, grid = false) {
  const page = createCanvas(width,height), ctx = page.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0,0,width,height);
  ctx.setTransform(...matrix);
  if (scan && matrix !== identity) {
    ctx.drawImage(drawing(false, identity, added, grid), 0, 0);
    return page;
  }
  ctx.scale(3,3);
  ctx.lineWidth = 2;
  if (grid) {
    for (let x = 70; x < 520; x += 50) for (let y = 60; y < 330; y += 45) ctx.strokeRect(x,y,30,30);
    return page;
  }
  for (const [x,y,w,h] of [[30,40,510,330],[58,60,91,73],[225,85,145,38],[390,180,95,98],[80,278,127,44]]) {
    ctx.strokeRect(x,y,w,h);
  }
  ctx.beginPath(); ctx.moveTo(100,150); ctx.lineTo(added ? 420 : 340,150); ctx.stroke();
  return page;
}
function raster(page: Canvas, matrix: Affine, w = width, h = height) {
  const canvas = createCanvas(w,h), ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0,0,w,h);
  ctx.setTransform(...matrix); ctx.drawImage(page,0,0);
  return ctx.getImageData(0,0,w,h);
}

function similarity(degrees: number, scale: number): Affine {
  const a = scale * Math.cos(degrees * Math.PI / 180), b = scale * Math.sin(degrees * Math.PI / 180);
  return [a,b,-b,a,24 + width/2 - a*width/2 + b*height/2,-12 + height/2 - b*width/2 - a*height/2];
}

const cases = [[0,1],[-4,1],[0,0.84],[-4,0.93],[8,0.81]] as const;
for (const scan of [false,true]) {
  const kind = scan ? 'scan' : 'vector';
  it.each(cases)('fits ' + kind + ' at %d degrees and scale %d', async (degrees, scale) => {
    const known = similarity(degrees, scale);
    const old = drawing(scan, identity);
    for (const added of [false, true]) {
      const current = drawing(scan,known,added);
      const proposal = suggestRevisionRegistration(raster(old,identity), raster(current,identity));
      expect(proposal).not.toBeNull();
      const [a,b,c,d] = proposal!.anchors.map(({x,y}) => ({x: x*width, y: y*height}));
      const fit = alignRevision(a,b,c,d)!;
      const residual = Math.max(...[[100,100],[1620,120],[400,980],[1500,1000]].map(([x,y]) =>
        Math.hypot((fit[0]-known[0])*x+(fit[2]-known[2])*y+fit[4]-known[4],
          (fit[1]-known[1])*x+(fit[3]-known[3])*y+fit[5]-known[5])));
      const frame = revisionFrame(old,current,fit);
      const left = raster(old,frame.older, frame.width,frame.height), right = raster(current,frame.newer,frame.width,frame.height);
      const mask = new Uint8Array(frame.width * frame.height);
      const differences = await inspectRevisionInk(left.data, right.data, new Uint8ClampedArray(left.data.length),
        mask, frame.width, frame.height, new AbortController().signal, degrees !== 0 || scale !== 1);
      // The midpoint of the extension must still be flagged in the unfiltered transfer mask.
      const [u,v,w,z,x,y] = frame.older;
      const column = Math.floor(u * 1140 + w * 450 + x), row = Math.floor(v * 1140 + z * 450 + y);
      expect(mask[row * frame.width + column]).toBe(Number(added));
      expect(residual).toBeLessThan(0.75);
      expect(differences?.counts.removals).toBe(0);
      expect(differences?.counts.recolored).toBe(0);
      if (added) expect(differences!.counts.additions).toBeGreaterThan(700);
      else expect(differences?.zones).toEqual([]);
    }
  });
  it('refuses repetitive ' + kind + ' motifs', () => {
    const old = raster(drawing(scan,identity,false,true),identity);
    for (const matrix of [similarity(0,1), similarity(-4,0.93)]) {
      expect(suggestRevisionRegistration(old,raster(drawing(scan,matrix,false,true),identity))).toBeNull();
    }
  });
}

it('keeps insufficient and rotationally ambiguous drawings manual', () => {
  const page = createCanvas(240,160), ctx = page.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0,0,240,160);
  const suggest = () => suggestRevisionRegistration(raster(page,identity,240,160), raster(page,[1,0,0,1,7,3],240,160));
  expect(suggest()).toBeNull();
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(20,80); ctx.lineTo(220,80); ctx.stroke();
  expect(suggest()).toBeNull();
  ctx.strokeRect(20,20,200,120);
  expect(suggest()).toBeNull();
});

it('filters only resampling fringes in the overlay and keeps every change in the transfer mask', async () => {
  const width = 12, height = 3;
  const from = new Uint8ClampedArray(width * height * 4).fill(255), to = from.slice();
  const paint = (image: Uint8ClampedArray, x: number, colour: number[]) => image.set(colour, (width + x) * 4);
  paint(from, 3, [0,0,0]); paint(to, 3, [0,0,0]);
  paint(to, 4, [120,120,120]); // Sampling fringe, across the boundary between two zones.
  paint(to, 5, [0,0,0]); // A genuine one-pixel addition.
  paint(from, 8, [120,120,120]); // An isolated light mark was removed.
  paint(from, 10, [255,0,0]); paint(to, 10, [0,0,255]); // Coincident network changed colour.
  const mask = new Uint8Array(width * height);
  const compare = (filter: boolean) => inspectRevisionInk(from,to,new Uint8ClampedArray(from.length),
    mask,width,height,new AbortController().signal, filter);
  expect((await compare(false))?.counts).toEqual({ additions: 2, removals: 1, recolored: 1 });
  const strict = mask.slice();
  expect((await compare(true))?.counts).toEqual({ additions: 1, removals: 1, recolored: 1 });
  expect(mask).toEqual(strict);
  expect(mask[width + 4]).toBe(1);
});

it('retains a lighter network colour across an entire resampled stroke', async () => {
  const width = 24, height = 6;
  const from = new Uint8ClampedArray(width * height * 4).fill(255), to = from.slice();
  for (let x = 2; x < width - 2; x++) {
    from.set([0,0,0], (width * 2 + x) * 4);
    to.set([255,60,60], (width * 2 + x) * 4);
    // Same hue, different coverage at the lower edge.
    from.set([255,0,0], (width * 3 + x) * 4);
    to.set([255,70,70], (width * 3 + x) * 4);
  }
  const mask = new Uint8Array(width * height);
  const result = await inspectRevisionInk(from, to, new Uint8ClampedArray(from.length), mask,
    width, height, new AbortController().signal, true);
  expect(result?.counts).toEqual({ additions: 0, removals: 0, recolored: 20 });
  expect(mask.filter(Boolean)).toHaveLength(40);
});
