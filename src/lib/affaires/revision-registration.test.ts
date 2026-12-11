import { expect, it } from 'vitest';
import { inspectRevisionInk } from './plan-revision-overlay';
import { suggestRevisionTranslation, type RevisionImage } from './revision-registration';

type Line = [number, number, number, number];
const drawing: Line[] = [[13,16,136,16],[13,16,13,91],[13,91,136,91],[136,16,136,91],
  [42,23,42,66],[21,66,42,66],[56,25,97,25],[97,25,97,77],[76,54,104,54],[28,78,59,78]];
function sheet(lines: Line[], dx = 0, dy = 0): RevisionImage {
  const width = 168, height = 114, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [u,v,a,b] of lines) for (let y=v+dy; y<=b+dy; y++) for (let x=u+dx; x<=a+dx; x++) {
    if (x>=0 && x<width && y>=0 && y<height) data.fill(0,4*(width*y+x),4*(width*y+x)+3);
  }
  return { width, height, data };
}

it.each([false,true])('registers a displaced drawing, keeping only the genuine addition (added=%s)', async (added) => {
  const extra: Line = [110,72,124,72];
  const old = sheet(drawing), next = sheet(added ? [...drawing,extra] : drawing, 12,-7);
  const proposal = suggestRevisionTranslation(old,next);
  expect(proposal).toMatchObject({dx:12,dy:-7});
  const [a,b,c,d] = proposal!.anchors;
  expect(b.x-a.x).toBeCloseTo(12/old.width); expect(d.y-c.y).toBeCloseTo(-7/old.height);
  const aligned = sheet(drawing, proposal!.dx, proposal!.dy);
  const changes = new Uint8Array(old.width * old.height);
  const result = await inspectRevisionInk(aligned.data,next.data,new Uint8ClampedArray(next.data.length),changes,
    old.width,old.height,new AbortController().signal);
  expect(result?.counts).toEqual({additions: added ? 15 : 0, removals:0,recolored:0});
  expect(result?.zones).toHaveLength(added ? 1 : 0);
  if (added) expect(result?.zones[0]).toMatchObject({row:1,column:2,additions:15});
});

it('leaves a rotated drawing, a blank scan, a single pipe and a repeated grid to manual registration', () => {
  const rotated = drawing.map(([x,y,u,v]) => [105-v,x,105-y,u] as Line);
  expect(suggestRevisionTranslation(sheet(drawing),sheet(rotated))).toBeNull();
  expect(suggestRevisionTranslation(sheet([]),sheet([]))).toBeNull();
  const pipe: Line[] = [[14,35,145,35]];
  expect(suggestRevisionTranslation(sheet(pipe),sheet(pipe,5,4))).toBeNull();
  const grid: Line[] = [];
  for (let i=0; i<12; i++) grid.push([20+8*i,14,20+8*i,90],[20,14+i*6,108,14+i*6]);
  expect(suggestRevisionTranslation(sheet(grid),sheet(grid,5,4))).toBeNull();
});

it('stops computing a superseded page and leaves differently sized pages to manual registration', async () => {
  const a = sheet(drawing), b = { ...a, width: a.width-1 };
  expect(suggestRevisionTranslation(a,b)).toBeNull();
  const stopped = AbortSignal.abort();
  expect(await inspectRevisionInk(a.data,a.data,new Uint8ClampedArray(a.data.length),new Uint8Array(a.width*a.height),a.width,a.height,stopped)).toBeNull();
});
