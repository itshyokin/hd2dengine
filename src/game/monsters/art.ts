/**
 * Creature pictures (Update 166): a sheet region or a PNG of their own (front and back), or a placeholder drawn here
 * from their types' colours (a little pixel creature, its shape picked by its id) until an artist's art comes in.
 */
import { loadCanvas } from '../../shared/images';
import type { MonSprite, MonTypeDef, SpeciesDef } from './data';

const S = 48;

function shade(hex: string, f: number): string {
  const n = parseInt((/^#[0-9a-f]{6}$/i.test(hex) ? hex : '#9a9a9a').slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f))));
  return `rgb(${c.join(',')})`;
}

/** Hard pixel edges and a dark outline. */
function pixelate(cv: HTMLCanvasElement, outline: string): HTMLCanvasElement {
  const ctx = cv.getContext('2d')!;
  const { width: w, height: h } = cv;
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { if (d[i * 4 + 3] >= 110) { solid[i] = 1; d[i * 4 + 3] = 255; } else d[i * 4 + 3] = 0; }
  const n = parseInt(outline.slice(1), 16), oc = [n >> 16, (n >> 8) & 255, n & 255];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (solid[i]) continue;
    if ((x > 0 && solid[i - 1]) || (x < w - 1 && solid[i + 1]) || (y > 0 && solid[i - w]) || (y < h - 1 && solid[i + w])) {
      d[i * 4] = oc[0]; d[i * 4 + 1] = oc[1]; d[i * 4 + 2] = oc[2]; d[i * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

type C = CanvasRenderingContext2D;
const ell = (c: C, x: number, y: number, rx: number, ry: number, col: string, rot = 0) => { c.fillStyle = col; c.beginPath(); c.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); c.fill(); };
const poly = (c: C, pts: [number, number][], col: string) => { c.fillStyle = col; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); c.fill(); };

interface Look { body: string; belly: string; accent: string; dark: string }
/** Body layouts: where the head is (x, y, radius), and how the body is drawn. */
const SHAPES: { head: [number, number, number]; draw(c: C, s: Look): void }[] = [
  { head: [24, 26, 13], draw(c, s) { ell(c, 34, 44, 4, 3, s.dark); ell(c, 16, 44, 4, 3, s.dark); ell(c, 25, 31, 16, 14, s.body); ell(c, 23, 36, 9, 7, s.belly); } },
  { head: [17, 22, 10], draw(c, s) { for (const x of [16, 22, 30, 36]) ell(c, x, 42, 3, 5, s.dark); ell(c, 27, 33, 14, 9, s.body); ell(c, 24, 36, 8, 5, s.belly); ell(c, 17, 22, 10, 10, s.body); ell(c, 11, 26, 5, 4, s.belly); poly(c, [[38, 30], [46, 22], [42, 33]], s.accent); } },
  { head: [14, 26, 9], draw(c, s) { ell(c, 36, 32, 9, 8, s.body); ell(c, 25, 32, 8, 8, s.body); for (const x of [22, 28, 34]) ell(c, x, 41, 2, 3, s.dark); ell(c, 25, 33, 5, 4, s.belly); ell(c, 14, 28, 9, 9, s.body); } },
  { head: [23, 20, 10], draw(c, s) { ell(c, 19, 45, 3, 2, s.accent); ell(c, 29, 45, 3, 2, s.accent); ell(c, 24, 30, 13, 15, s.body); ell(c, 22, 34, 8, 9, s.belly); ell(c, 36, 31, 5, 10, s.dark, -0.3); ell(c, 12, 31, 5, 9, s.dark, 0.3); poly(c, [[13, 23], [7, 25], [13, 27]], s.accent); } },
  { head: [24, 28, 12], draw(c, s) { poly(c, [[8, 42], [6, 30], [14, 16], [28, 12], [40, 20], [43, 34], [38, 44]], s.body); poly(c, [[14, 40], [16, 32], [26, 30], [32, 38], [26, 43]], s.belly); ell(c, 34, 18, 3, 2, s.dark); ell(c, 39, 30, 2, 3, s.dark); } },
];

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** The placeholder: a little creature in its types' colours (seen from behind for `back`). */
export function placeholderCreature(sp: Pick<SpeciesDef, 'id' | 'types'>, types: MonTypeDef[], back = false): HTMLCanvasElement {
  const col = (i: number) => types.find((t) => t.id === sp.types[i])?.color ?? (i ? '' : '#9aa0a8');
  const main = col(0), second = col(1) || shade(main, 0.35);
  const s: Look = { body: main, belly: shade(main, 0.45), accent: second, dark: shade(main, -0.35) };
  const shape = SHAPES[hash(sp.id) % SHAPES.length];
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const c = cv.getContext('2d')!;
  if (back) { c.translate(S, 0); c.scale(-1, 1); }
  shape.draw(c, s);
  const [hx, hy, hr] = shape.head;
  if (!back) {
    const ey = hy - hr * 0.1, dx = hr * 0.42;
    for (const ex of [hx - dx - 1, hx + dx - 1]) { ell(c, ex, ey, 2.2, 3, '#1b1b24'); c.fillStyle = '#fff'; c.fillRect(Math.round(ex - 1), Math.round(ey - 2), 1, 1); }
    c.fillStyle = s.dark; c.fillRect(Math.round(hx - 2), Math.round(ey + 4), 3, 1);
  } else ell(c, hx, hy, hr * 0.8, hr * 0.7, s.dark);
  return pixelate(cv, '#1d1a26');
}

/** A sheet region (or a whole picture) cut into a canvas. */
async function cut(sprite: MonSprite, resolve: (p: string) => string): Promise<HTMLCanvasElement> {
  const img = await loadCanvas(resolve(sprite.image));
  if (sprite.w === undefined || sprite.h === undefined) return img;
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, sprite.w); cv.height = Math.max(1, sprite.h);
  cv.getContext('2d')!.drawImage(img, sprite.x ?? 0, sprite.y ?? 0, cv.width, cv.height, 0, 0, cv.width, cv.height);
  return cv;
}

/** Every creature's pictures, loaded once. */
export class CreatureArt {
  private cache = new Map<string, HTMLCanvasElement>();
  constructor(private readonly types: MonTypeDef[], private readonly resolve: (p: string) => string) {}

  async preload(species: SpeciesDef[]): Promise<void> {
    await Promise.all(species.flatMap((sp) => (['front', 'back'] as const).map(async (side) => {
      const sprite = sp[side];
      if (!sprite?.image) return;
      try { this.cache.set(`${sp.id}:${side}`, await cut(sprite, this.resolve)); } catch { console.warn(`Creature ${sp.name}: its ${side} picture “${sprite.image}” couldn’t be loaded`); }
    })));
  }

  /** Update 169: any picture (a trainer, the hero from behind): a PNG or a box on a sheet, loaded once. */
  async sprite(sprite: MonSprite | undefined): Promise<HTMLCanvasElement | null> {
    if (!sprite?.image) return null;
    const key = `sprite:${JSON.stringify(sprite)}`;
    const had = this.cache.get(key);
    if (had) return had;
    try { const c = await cut(sprite, this.resolve); this.cache.set(key, c); return c; } catch { console.warn(`The picture “${sprite.image}” couldn’t be loaded`); return null; }
  }

  /** Front (foes, menus) or back (yours in battle); a sheet picture, else its front mirrored, else the placeholder. */
  picture(sp: SpeciesDef, side: 'front' | 'back' = 'front'): HTMLCanvasElement {
    const own = this.cache.get(`${sp.id}:${side}`);
    if (own) return own;
    const key = `${sp.id}:${side}:ph`;
    let c = this.cache.get(key);
    if (!c) {
      const front = side === 'back' ? this.cache.get(`${sp.id}:front`) : undefined;
      if (front) { c = document.createElement('canvas'); c.width = front.width; c.height = front.height; const g = c.getContext('2d')!; g.translate(c.width, 0); g.scale(-1, 1); g.drawImage(front, 0, 0); }
      else c = placeholderCreature(sp, this.types, side === 'back');
      this.cache.set(key, c);
    }
    return c;
  }
}
