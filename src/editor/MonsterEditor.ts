/**
 * Database tabs for monster collecting (Update 166): System (the on/off switch), and while it's on, Creatures, Moves,
 * Types (with the chart), Encounters and Monster setup (starters, catching items, the Care Center's top-up).
 */
import { canvasFromBlob } from '../shared/images';
import { placeholderCreature } from '../game/monsters/art';
import { MON_STATS, MON_STAT_NAMES, type MonSprite, type MonsterData, type MoveDef, type SpeciesDef, monsterData } from '../game/monsters/data';
import type { ItemDef } from '../world/types';
import { checkbox, field, h, numberInput, openModal, select, textInput, toast } from './dom';
import type { EditorStore } from './store';
import { soundField } from './CommandEditor';
import { MOVE_FX, type MoveFx } from '../game/monsters/fx';

export type MonsterTab = 'creatures' | 'moves' | 'monTypes' | 'encounters' | 'monSetup';
export const MONSTER_TABS: [MonsterTab, string, string][] = [
  ['creatures', 'Creatures', 'paw'], ['moves', 'Moves', 'bolt'], ['monTypes', 'Types', 'chart'], ['encounters', 'Encounters', 'grass'], ['monSetup', 'Monster setup', 'star'],
];
export const isMonsterTab = (t: string): t is MonsterTab => MONSTER_TABS.some(([id]) => id === t);

export interface MonsterWork { data: MonsterData; sel: Record<MonsterTab, number>; map: string }
export function monsterWork(store: EditorStore): MonsterWork {
  return { data: structuredClone(monsterData(store.db.monsters)), sel: { creatures: 0, moves: 0, monTypes: 0, encounters: 0, monSetup: 0 }, map: store.mapName };
}

/** What's saved: nothing while it's off and empty. */
export function cleanMonsters(d: MonsterData): MonsterData | null {
  const empty = !d.types.length && !d.species.length && !d.moves.length && !d.starters.length && !Object.keys(d.encounters).length;
  if (!d.enabled && empty) return null;
  const out = structuredClone(d);
  if (!out.enabled) delete out.enabled;
  for (const [k, v] of Object.entries(out.encounters)) if (!v.length) delete out.encounters[k];
  return out;
}

const idFrom = (name: string, taken: string[]) => {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'new';
  let id = base, n = 2;
  while (taken.includes(id)) id = `${base}_${n++}`;
  return id;
};

/** A list on the left, the selected entry's form on the right (as the other Database tabs). */
function listLayout<T>(label: string, list: T[], sel: number, name: (x: T) => string, thumb: ((x: T) => HTMLElement) | null, pick: (i: number) => void, add: () => void, addLabel: string, form: HTMLElement[]): HTMLElement {
  const side = h('div', { class: 'item-list', role: 'listbox', 'aria-label': label },
    ...list.map((x, i) => h('button', { type: 'button', class: 'item-row', role: 'option', 'aria-selected': String(i === sel), onclick: () => pick(i) }, thumb ? thumb(x) : h('span'), h('span', {}, name(x)))),
    h('button', { type: 'button', class: 'btn item-add', onclick: add }, addLabel));
  return h('div', { class: 'items-layout' }, side, h('div', { class: 'item-form' }, ...form));
}

const del = (label: string, run: () => void) => h('div', { class: 'item-foot' }, h('button', { type: 'button', class: 'btn danger', onclick: run }, label));

/* ------------------------------------------------------------------ System */

export function systemSection(w: MonsterWork, rerender: () => void): HTMLElement {
  return h('section', { class: 'db-section' },
    h('h3', {}, 'Add-ons'),
    checkbox('Monster collecting', !!w.data.enabled, (v) => { if (v) w.data.enabled = true; else delete w.data.enabled; rerender(); }),
    h('p', { class: 'note' }, 'Creatures to catch in tall grass, raise and battle with (1 vs 1, Fight / Bag / Team / Run), trainers and a Care Center. On: the Creatures, Moves, Types, Encounters and Monster setup tabs appear, the Party menu becomes your Team, and events get the Monster command. Off: the game plays as it always has (its monster data is kept).'));
}

/* ------------------------------------------------------------------ pictures */

const pictures = new Map<string, HTMLCanvasElement>();
async function sheet(store: EditorStore, path: string): Promise<HTMLCanvasElement | null> {
  const have = pictures.get(path);
  if (have) return have;
  try {
    const b = store.files.get(path) ?? await store.project.readFile(path);
    store.files.set(path, b);
    const c = await canvasFromBlob(b);
    pictures.set(path, c);
    return c;
  } catch { return null; }
}

function cut(src: HTMLCanvasElement, s: MonSprite): HTMLCanvasElement {
  if (s.w === undefined || s.h === undefined) return src;
  const c = h('canvas', { width: Math.max(1, s.w), height: Math.max(1, s.h) });
  c.getContext('2d')!.drawImage(src, s.x ?? 0, s.y ?? 0, s.w, s.h, 0, 0, s.w, s.h);
  return c;
}

/** A creature's picture into `into` (a sheet region, its own PNG, or the placeholder). */
function showPicture(store: EditorStore, d: MonsterData, sp: SpeciesDef, side: 'front' | 'back', into: HTMLElement): void {
  const put = (c: HTMLCanvasElement) => { const img = h('img', { src: c.toDataURL(), alt: `${sp.name} (${side})`, class: 'monster-pic' }); into.replaceChildren(img); };
  const s = sp[side];
  if (!s?.image) { put(placeholderCreature(sp, d.types, side === 'back')); return; }
  void sheet(store, s.image).then((c) => (c ? put(cut(c, s)) : into.replaceChildren(h('span', { class: 'hint' }, `Missing: ${s.image}`))));
}

/** Drag a box over a sheet to cut a creature from it (snaps to 8 px, or whole cells if set). */
function pickRegion(src: HTMLCanvasElement, start: MonSprite, done: (r: { x: number; y: number; w: number; h: number }) => void): void {
  let cell = 8, r = { x: start.x ?? 0, y: start.y ?? 0, w: start.w ?? src.width, h: start.h ?? src.height };
  const canvas = h('canvas', { class: 'sheet-canvas', 'aria-label': 'The sheet: drag over the creature' });
  const wrap = h('div', { class: 'sheet-wrap' }, canvas);
  const info = h('span', { class: 'importer-foot' });
  let k = 1;
  const draw = () => {
    const avail = Math.max(200, (wrap.clientWidth || 720) - 4);
    k = src.width * 2 <= avail ? 2 : Math.min(1, avail / src.width);
    canvas.width = Math.round(src.width * k); canvas.height = Math.round(src.height * k);
    const g = canvas.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#1b2030'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(src, 0, 0, canvas.width, canvas.height);
    g.fillStyle = 'rgba(255,176,74,0.18)'; g.strokeStyle = '#ffb04a'; g.lineWidth = 2;
    g.fillRect(r.x * k, r.y * k, r.w * k, r.h * k); g.strokeRect(r.x * k + 1, r.y * k + 1, r.w * k - 2, r.h * k - 2);
    info.textContent = `x ${r.x}, y ${r.y}, ${r.w} × ${r.h} px`;
  };
  let from: [number, number] | null = null;
  const at = (e: PointerEvent): [number, number] => { const b = canvas.getBoundingClientRect(); return [Math.floor((e.clientX - b.left) * (canvas.width / b.width) / k), Math.floor((e.clientY - b.top) * (canvas.height / b.height) / k)]; };
  const snapLo = (v: number) => Math.floor(v / cell) * cell, snapHi = (v: number) => Math.ceil((v + 1) / cell) * cell;
  canvas.addEventListener('pointerdown', (e) => { from = at(e); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!from) return;
    const [x, y] = at(e), x0 = snapLo(Math.min(from[0], x)), y0 = snapLo(Math.min(from[1], y));
    r = { x: x0, y: y0, w: Math.min(src.width, snapHi(Math.max(from[0], x))) - x0, h: Math.min(src.height, snapHi(Math.max(from[1], y))) - y0 };
    draw();
  });
  canvas.addEventListener('pointerup', () => { from = null; });
  const grid = select([['8', 'Snap to 8 px'], ['16', '16 px'], ['32', '32 px'], ['48', '48 px'], ['64', '64 px'], ['1', 'No snapping']], '8', (v) => { cell = Number(v); });
  openModal('Cut the creature from the sheet', h('div', { class: 'form' }, field('Grid', grid), wrap, info), [
    { label: 'Cancel' },
    { label: 'Use this', primary: true, onClick: () => { done(r); } },
  ], undefined, { wide: true });
  setTimeout(draw, 30);
}

/** Choose an image file (a sheet or one creature): saved to assets/monsters/. */
function chooseImage(store: EditorStore, id: string, done: (path: string, c: HTMLCanvasElement) => void): void {
  const input = h('input', { type: 'file', accept: 'image/png,image/webp,image/gif' });
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (!f) return;
    let c: HTMLCanvasElement;
    try { c = await canvasFromBlob(f); } catch { toast('That file isn’t an image the browser can read', 'error'); return; }
    const path = `assets/monsters/${id}_${Date.now().toString(36)}.png`;
    const p = store.project, keep = p.canSave && p.canStoreImages;
    try { if (keep) await p.writeFile(path, f); } catch (err) { toast(`Couldn’t save the picture: ${err instanceof Error ? err.message : String(err)}`, 'error'); return; }
    store.files.set(path, f);
    pictures.set(path, c);
    if (!keep) toast('Picture kept for this session only: open the project folder itself to save imported images.');
    done(path, c);
  });
  input.click();
}

/** Images already used by creatures (sheets to cut more from). */
const usedImages = (d: MonsterData) => [...new Set(d.species.flatMap((s) => [s.front?.image, s.back?.image]).filter((x): x is string => !!x))];

function spriteField(store: EditorStore, d: MonsterData, sp: SpeciesDef, side: 'front' | 'back', rerender: () => void): HTMLElement {
  const box = h('div', { class: 'monster-pic-box' });
  showPicture(store, d, sp, side, box);
  const s = sp[side];
  const set = (v: MonSprite | undefined) => { if (v) sp[side] = v; else delete sp[side]; rerender(); };
  const fromSheet = (path: string) => void sheet(store, path).then((c) => { if (c) pickRegion(c, s?.image === path ? s : { image: path, x: 0, y: 0, w: Math.min(c.width, 64), h: Math.min(c.height, 64) }, (r) => set({ image: path, ...r })); else toast(`Couldn’t read ${path}`, 'error'); });
  const used = usedImages(d);
  const n = (k: 'x' | 'y' | 'w' | 'h') => numberInput(s?.[k] ?? 0, (v) => { if (!s) return; s[k] = Math.max(0, Math.round(v)); rerender(); }, { step: 1, min: 0, 'aria-label': `${side} ${k}`, class: 'db-num' });
  return h('div', { class: 'monster-sprite' },
    h('div', { class: 'section-label' }, side === 'front' ? 'Front (foes, menus)' : 'Back (yours in battle)'),
    box,
    h('div', { class: 'stack row' },
      h('button', { type: 'button', class: 'btn', onclick: () => chooseImage(store, sp.id, (path, c) => (c.width > 160 || c.height > 160 ? fromSheet(path) : set({ image: path }))) }, 'Choose picture…'),
      used.length ? select([['', 'Cut from a sheet…'], ...used.map((u) => [u, u.split('/').pop()!] as [string, string])], '', (v) => { if (v) fromSheet(v); }, { 'aria-label': `${side}: cut from a sheet` }) : h('span'),
      s ? h('button', { type: 'button', class: 'btn ghost', onclick: () => set(undefined) }, side === 'back' ? 'Use the front, mirrored' : 'Use the placeholder') : h('span')),
    s && s.w !== undefined ? h('div', { class: 'field-row' }, field('X', n('x')), field('Y', n('y')), field('W', n('w')), field('H', n('h'))) : h('span'));
}

/**
 * Update 169: any picture (the hero from behind, a trainer): its own PNG or a box cut from a sheet; `fallback` is shown
 * while none is set. `set(undefined)` clears it.
 */
export function pictureField(store: EditorStore, label: string, value: MonSprite | undefined, set: (v: MonSprite | undefined) => void, fallback: string, fileId: string): HTMLElement {
  const box = h('div', { class: 'monster-pic-box' });
  let s = value;
  const show = () => {
    if (!s?.image) { box.replaceChildren(h('span', { class: 'hint' }, fallback)); return; }
    const cur = s;
    void sheet(store, cur.image).then((c) => box.replaceChildren(c ? h('img', { src: cut(c, cur).toDataURL(), alt: label, class: 'monster-pic' }) : h('span', { class: 'hint' }, `Missing: ${cur.image}`)));
  };
  const put = (v: MonSprite | undefined) => { s = v; set(v); show(); clearBtn.hidden = !v; };
  const fromSheet = (path: string) => void sheet(store, path).then((c) => { if (c) pickRegion(c, s?.image === path ? s : { image: path, x: 0, y: 0, w: Math.min(c.width, 64), h: Math.min(c.height, 64) }, (r) => put({ image: path, ...r })); else toast(`Couldn’t read ${path}`, 'error'); });
  const clearBtn = h('button', { type: 'button', class: 'btn ghost', onclick: () => put(undefined) }, 'Clear');
  clearBtn.hidden = !s;
  show();
  return h('div', { class: 'monster-sprite' },
    h('div', { class: 'section-label' }, label), box,
    h('div', { class: 'stack row' },
      h('button', { type: 'button', class: 'btn', onclick: () => chooseImage(store, fileId, (path, c) => (c.width > 200 || c.height > 200 ? fromSheet(path) : put({ image: path }))) }, 'Choose picture…'),
      s?.image ? h('button', { type: 'button', class: 'btn', onclick: () => fromSheet(s!.image) }, 'Cut again…') : h('span'),
      clearBtn));
}

/* ------------------------------------------------------------------ Creatures */

function newSpecies(d: MonsterData): SpeciesDef {
  const t = d.types[0]?.id;
  return { id: idFrom('creature', d.species.map((s) => s.id)), name: 'New creature', types: t ? [t] : [], base: { hp: 45, atk: 49, def: 49, spa: 50, spd: 50, spe: 45 }, catchRate: 45, baseExp: 64, learnset: [] };
}

function creaturesTab(store: EditorStore, w: MonsterWork, rerender: () => void): HTMLElement[] {
  const d = w.data, list = d.species;
  w.sel.creatures = Math.max(0, Math.min(w.sel.creatures, list.length - 1));
  const sp = list[w.sel.creatures];
  const typeOpts: [string, string][] = d.types.map((t) => [t.id, t.name]);
  const moveOpts: [string, string][] = d.moves.length ? d.moves.map((m) => [m.id, m.name]) : [['', '(add moves in Moves)']];
  const form: HTMLElement[] = [];
  if (!sp) form.push(h('p', { class: 'note' }, 'No creatures yet. Add Types and Moves first, then the creatures that use them.'));
  else {
    const total = MON_STATS.reduce((a, k) => a + sp.base[k], 0);
    const bars = h('div', { class: 'monster-stats' }, ...MON_STATS.map((k) => {
      const bar = h('span', { class: 'monster-bar' }, h('span', { style: `width:${Math.min(100, sp.base[k] / 2.55)}%;background:${sp.base[k] < 60 ? '#d8743a' : sp.base[k] < 90 ? '#d8c03a' : '#3cb05a'}` }));
      return h('div', { class: 'monster-stat' }, h('span', { class: 'monster-stat-name' }, MON_STAT_NAMES[k]),
        numberInput(sp.base[k], (v) => { sp.base[k] = Math.max(1, Math.min(255, Math.round(v))); rerender(); }, { step: 1, min: 1, max: 255, 'aria-label': MON_STAT_NAMES[k], class: 'db-num' }), bar);
    }), h('div', { class: 'hint' }, `Total ${total}`));
    const learn = h('div', { class: 'monster-rows' }, ...sp.learnset.map((row, k) => h('div', { class: 'monster-row' },
      numberInput(row[0], (v) => { row[0] = Math.max(1, Math.min(100, Math.round(v))); }, { step: 1, min: 1, max: 100, 'aria-label': `Level ${k + 1}`, class: 'db-num' }),
      select(moveOpts, row[1], (v) => (row[1] = v), { 'aria-label': `Move ${k + 1}` }),
      h('button', { type: 'button', class: 'mini-btn', 'aria-label': `Remove move ${k + 1}`, onclick: () => { sp.learnset.splice(k, 1); rerender(); } }, '✕'))),
      h('button', { type: 'button', class: 'btn', disabled: !d.moves.length, onclick: () => { const last = sp.learnset[sp.learnset.length - 1]; sp.learnset.push([last ? last[0] + 4 : 1, d.moves[0]?.id ?? '']); rerender(); } }, '+ Add move'),
      h('button', { type: 'button', class: 'btn ghost', onclick: () => { sp.learnset.sort((a, b) => a[0] - b[0]); rerender(); } }, 'Sort by level'));
    form.push(
      h('section', { class: 'db-section' }, h('h3', {}, 'General'),
        h('div', { class: 'field-row' },
          field('Name', textInput(sp.name, (v) => { sp.name = v.trim() || sp.name; rerender(); })),
          field('ID', textInput(sp.id, (v) => { const id = v.trim().replace(/[^A-Za-z0-9_-]+/g, '_'); if (id && !list.some((o) => o !== sp && o.id === id)) sp.id = id; rerender(); }), 'Used by encounters, starters and trainers.')),
        h('div', { class: 'field-row' },
          field('Type 1', select(typeOpts.length ? typeOpts : [['', '(add types in Types)']], sp.types[0] ?? '', (v) => { sp.types[0] = v; rerender(); })),
          field('Type 2', select([['', '(none)'], ...typeOpts], sp.types[1] ?? '', (v) => { if (v) sp.types[1] = v; else sp.types.length = 1; rerender(); }))),
        h('div', { class: 'field-row' },
          field('Catch rate', numberInput(sp.catchRate, (v) => (sp.catchRate = Math.max(1, Math.min(255, Math.round(v)))), { step: 1, min: 1, max: 255 }), '3: very hard, 45: a starter, 255: easy.'),
          field('Base EXP', numberInput(sp.baseExp, (v) => (sp.baseExp = Math.max(1, Math.round(v))), { step: 1, min: 1 }), 'EXP it gives when beaten (times its level, ÷ 7).')),
        soundField('Cry', sp.cry, (v) => { if (v) sp.cry = v; else delete sp.cry; }, 'Heard when it appears or comes out of its orb; the battle waits for it to finish. None: a made-up cry of its own. Import sounds in Database → Audio.')),
      h('section', { class: 'db-section' }, h('h3', {}, 'Base stats'), bars),
      h('section', { class: 'db-section' }, h('h3', {}, 'Pictures'),
        h('div', { class: 'monster-sprites' }, spriteField(store, d, sp, 'front', rerender), spriteField(store, d, sp, 'back', rerender)),
        h('p', { class: 'note' }, 'A PNG of its own, or a box cut from a sheet of many. No picture: a placeholder in its types’ colours. Reference sheets you don’t own the rights to are for trying things out only: keep them out of a public repository.')),
      h('section', { class: 'db-section' }, h('h3', {}, 'Moves learned'), learn,
        h('p', { class: 'note' }, 'It knows the last four it learned up to its level when met or given; later ones are learned as it levels up (the player picks one to forget when it knows four).')),
      del('Delete creature', () => { list.splice(w.sel.creatures, 1); w.sel.creatures = Math.max(0, w.sel.creatures - 1); rerender(); }));
  }
  const thumb = (s: SpeciesDef) => { const c = h('span', { class: 'item-icon' }); showPicture(store, d, s, 'front', c); return c; };
  return [listLayout('Creatures', list, w.sel.creatures, (s) => s.name, thumb, (i) => { w.sel.creatures = i; rerender(); },
    () => { list.push(newSpecies(d)); w.sel.creatures = list.length - 1; rerender(); }, '+ New creature', form)];
}

/* ------------------------------------------------------------------ Moves */

function movesTab(w: MonsterWork, rerender: () => void): HTMLElement[] {
  const d = w.data, list = d.moves;
  w.sel.moves = Math.max(0, Math.min(w.sel.moves, list.length - 1));
  const mv = list[w.sel.moves];
  const typeOpts: [string, string][] = d.types.length ? d.types.map((t) => [t.id, t.name]) : [['', '(add types in Types)']];
  const form: HTMLElement[] = [];
  if (!mv) form.push(h('p', { class: 'note' }, 'No moves yet.'));
  else {
    const effect = mv.effect;
    form.push(
      h('section', { class: 'db-section' }, h('h3', {}, 'General'),
        h('div', { class: 'field-row' },
          field('Name', textInput(mv.name, (v) => { mv.name = v.trim() || mv.name; rerender(); })),
          field('ID', textInput(mv.id, (v) => { const id = v.trim().replace(/[^A-Za-z0-9_-]+/g, '_'); if (id && !list.some((o) => o !== mv && o.id === id)) { for (const s of d.species) for (const r of s.learnset) if (r[1] === mv.id) r[1] = id; mv.id = id; } rerender(); }))),
        h('div', { class: 'field-row' },
          field('Type', select(typeOpts, mv.type, (v) => (mv.type = v))),
          field('Category', select([['physical', 'Physical (Attack vs Defense)'], ['special', 'Special (Sp. Atk vs Sp. Def)'], ['status', 'Status (raises or lowers a stat)']], mv.category, (v) => { mv.category = v as MoveDef['category']; if (v === 'status') { mv.power = 0; mv.effect ??= { target: 'foe', stat: 'atk', stages: -1 }; } else delete mv.effect; rerender(); }))),
        h('div', { class: 'field-row' },
          mv.category === 'status' ? h('span') : field('Power', numberInput(mv.power, (v) => (mv.power = Math.max(0, Math.round(v))), { step: 5, min: 0 })),
          field('Accuracy', numberInput(mv.accuracy, (v) => (mv.accuracy = Math.max(0, Math.min(100, Math.round(v)))), { step: 5, min: 0, max: 100 }), '0: never misses.'),
          field('PP', numberInput(mv.pp, (v) => (mv.pp = Math.max(1, Math.round(v))), { step: 5, min: 1 }), 'Uses before a Care Center visit.'),
          field('Priority', numberInput(mv.priority ?? 0, (v) => { const p = Math.round(v); if (p) mv.priority = p; else delete mv.priority; }, { step: 1, min: -5, max: 5 }), '+1 goes first (Quick Attack).')),
        field('Animation', select(MOVE_FX.map(([k, n]) => [k, n] as [string, string]), mv.fx ?? 'auto', (v) => { if (v === 'auto') delete mv.fx; else mv.fx = v as MoveFx; }), 'How it looks in battle. Orbs, beams and bursts take the move’s type colour.')),
      effect ? h('section', { class: 'db-section' }, h('h3', {}, 'Effect'),
        h('div', { class: 'field-row' },
          field('On', select([['foe', 'The foe'], ['self', 'Itself']], effect.target, (v) => (effect.target = v as 'foe' | 'self'))),
          field('Stat', select(MON_STATS.filter((k) => k !== 'hp').map((k) => [k, MON_STAT_NAMES[k]] as [string, string]), effect.stat, (v) => (effect.stat = v as typeof effect.stat))),
          field('Stages', numberInput(effect.stages, (v) => (effect.stages = Math.max(-6, Math.min(6, Math.round(v))) || -1), { step: 1, min: -6, max: 6 }), '-1: lowers it a little (Growl), +2: sharply.'))) : h('span'),
      del('Delete move', () => { const id = mv.id; list.splice(w.sel.moves, 1); for (const s of d.species) s.learnset = s.learnset.filter((r) => r[1] !== id); w.sel.moves = Math.max(0, w.sel.moves - 1); rerender(); }));
  }
  const dot = (m: MoveDef) => h('span', { class: 'monster-type-dot', style: `background:${d.types.find((t) => t.id === m.type)?.color ?? '#888'}` });
  return [listLayout('Moves', list, w.sel.moves, (m) => m.name, dot, (i) => { w.sel.moves = i; rerender(); },
    () => { list.push({ id: idFrom('move', list.map((m) => m.id)), name: 'New move', type: d.types[0]?.id ?? '', category: 'physical', power: 40, accuracy: 100, pp: 35 }); w.sel.moves = list.length - 1; rerender(); }, '+ New move', form)];
}

/* ------------------------------------------------------------------ Types */

function typesTab(w: MonsterWork, rerender: () => void): HTMLElement[] {
  const d = w.data, list = d.types;
  w.sel.monTypes = Math.max(0, Math.min(w.sel.monTypes, list.length - 1));
  const t = list[w.sel.monTypes];
  const form: HTMLElement[] = [];
  if (t) {
    const col = h('input', { type: 'color', value: t.color, 'aria-label': 'Colour' }) as HTMLInputElement;
    col.addEventListener('change', () => { t.color = col.value; rerender(); });
    form.push(h('section', { class: 'db-section' }, h('h3', {}, 'Type'),
      h('div', { class: 'field-row' },
        field('Name', textInput(t.name, (v) => { t.name = v.trim() || t.name; rerender(); })),
        field('Colour', col, 'Its moves and placeholder creatures use it.'))),
    del('Delete type', () => { const id = t.id; list.splice(w.sel.monTypes, 1); delete d.chart[id]; for (const row of Object.values(d.chart)) delete row[id]; w.sel.monTypes = Math.max(0, w.sel.monTypes - 1); rerender(); }));
  }
  // The chart: attacking type down the side, defending across the top; tap a cell: ×1 → ×2 → ×½ → ×0.
  const label = (v: number) => (v === 2 ? '2' : v === 0.5 ? '½' : v === 0 ? '0' : '');
  const next = (v: number) => (v === 1 ? 2 : v === 2 ? 0.5 : v === 0.5 ? 0 : 1);
  const chart = list.length ? h('table', { class: 'monster-chart' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Atk ↓ / Def →'), ...list.map((x) => h('th', { style: `color:${x.color}` }, x.name)))),
    h('tbody', {}, ...list.map((a) => h('tr', {}, h('th', { style: `color:${a.color}` }, a.name), ...list.map((b) => {
      const v = d.chart[a.id]?.[b.id] ?? 1;
      return h('td', {}, h('button', { type: 'button', class: `monster-cell v${String(v).replace('.', '')}`, 'aria-label': `${a.name} on ${b.name}: ×${v}`, onclick: () => {
        const n = next(v), row = (d.chart[a.id] ??= {});
        if (n === 1) delete row[b.id]; else row[b.id] = n;
        if (!Object.keys(row).length) delete d.chart[a.id];
        rerender();
      } }, label(v)));
    }))))) : h('span');
  form.push(h('section', { class: 'db-section' }, h('h3', {}, 'Type chart'), chart,
    h('p', { class: 'note' }, 'How much damage a move of one type (down the side) does to a creature of another (across the top). Tap a square: blank ×1, 2 super effective, ½ not very effective, 0 no effect.')));
  const dot = (x: { color: string }) => h('span', { class: 'monster-type-dot', style: `background:${x.color}` });
  return [listLayout('Types', list, w.sel.monTypes, (x) => x.name, dot, (i) => { w.sel.monTypes = i; rerender(); },
    () => { list.push({ id: idFrom('type', list.map((x) => x.id)), name: 'New type', color: '#9a9a9a' }); w.sel.monTypes = list.length - 1; rerender(); }, '+ New type', form)];
}

/* ------------------------------------------------------------------ Encounters */

function encountersTab(store: EditorStore, w: MonsterWork, rerender: () => void): HTMLElement[] {
  const d = w.data;
  const maps = [...new Set([...store.maps, ...Object.keys(d.encounters)])];
  if (!maps.includes(w.map)) w.map = maps[0] ?? '';
  const rows = d.encounters[w.map] ?? [];
  const spOpts: [string, string][] = d.species.length ? d.species.map((s) => [s.id, s.name]) : [['', '(add creatures in Creatures)']];
  const total = rows.reduce((a, r) => a + r.weight, 0) || 1;
  const list = h('div', { class: 'monster-rows' }, ...rows.map((r, k) => h('div', { class: 'monster-row' },
    select(spOpts, r.species, (v) => (r.species = v), { 'aria-label': `Creature ${k + 1}` }),
    h('label', { class: 'monster-inline' }, 'Lv', numberInput(r.min, (v) => { r.min = Math.max(1, Math.min(100, Math.round(v))); }, { step: 1, min: 1, max: 100, class: 'db-num' })),
    h('label', { class: 'monster-inline' }, 'to', numberInput(r.max, (v) => { r.max = Math.max(1, Math.min(100, Math.round(v))); }, { step: 1, min: 1, max: 100, class: 'db-num' })),
    h('label', { class: 'monster-inline' }, `Weight (${Math.round((r.weight / total) * 100)}%)`, numberInput(r.weight, (v) => { r.weight = Math.max(0, Math.round(v)); rerender(); }, { step: 5, min: 0, class: 'db-num' })),
    h('button', { type: 'button', class: 'mini-btn', 'aria-label': `Remove creature ${k + 1}`, onclick: () => { rows.splice(k, 1); if (!rows.length) delete d.encounters[w.map]; rerender(); } }, '✕'))),
  h('button', { type: 'button', class: 'btn', disabled: !d.species.length || !w.map, onclick: () => { const last = rows[rows.length - 1]; (d.encounters[w.map] ??= rows).push({ species: last?.species ?? d.species[0].id, min: last?.min ?? 2, max: last?.max ?? 4, weight: 20 }); rerender(); } }, '+ Add creature'));
  return [h('section', { class: 'db-section' }, h('h3', {}, 'Wild creatures'),
    h('div', { class: 'field-row' },
      field('Map', select(maps.map((m) => [m, `${m}${d.encounters[m]?.length ? ` (${d.encounters[m].length})` : ''}`] as [string, string]), w.map, (v) => { w.map = v; rerender(); })),
      field('Chance per step in tall grass (%)', numberInput(d.encounterRate ?? 12, (v) => { const n = Math.max(1, Math.min(100, Math.round(v))); if (n === 12) delete d.encounterRate; else d.encounterRate = n; }, { step: 1, min: 1, max: 100 }), 'For every map. 12: about one every eight steps.')),
    list,
    h('p', { class: 'note' }, 'They come out of tall grass (grass props on the map, the ones that rustle as you walk through), and only on maps with creatures here. Safe zones never have them.'))];
}

/* ------------------------------------------------------------------ Setup */

function setupTab(store: EditorStore, w: MonsterWork, rerender: () => void): HTMLElement[] {
  const d = w.data, items: ItemDef[] = store.db.items ?? [];
  const spOpts: [string, string][] = d.species.map((s) => [s.id, s.name]);
  const itemOpts: [string, string][] = items.map((x) => [x.id, x.name]);
  const starters = h('div', { class: 'monster-rows' }, ...d.starters.map((id, k) => h('div', { class: 'monster-row' },
    select(spOpts.length ? spOpts : [['', '(add creatures first)']], id, (v) => (d.starters[k] = v), { 'aria-label': `Starter ${k + 1}` }),
    h('button', { type: 'button', class: 'mini-btn', 'aria-label': `Remove starter ${k + 1}`, onclick: () => { d.starters.splice(k, 1); rerender(); } }, '✕'))),
  h('button', { type: 'button', class: 'btn', disabled: !spOpts.length || d.starters.length >= 6, onclick: () => { d.starters.push(spOpts[Math.min(d.starters.length, spOpts.length - 1)][0]); rerender(); } }, '+ Add starter'));
  const caps = d.captureItems ?? [];
  const capture = h('div', { class: 'stack' }, ...items.filter((x) => x.kind !== 'equipment').map((x) => checkbox(x.name, caps.includes(x.id), (v) => {
    const s = new Set(d.captureItems ?? []);
    if (v) s.add(x.id); else s.delete(x.id);
    if (s.size) d.captureItems = [...s]; else delete d.captureItems;
  })));
  const top = d.careTopUp ?? [];
  const topUp = h('div', { class: 'monster-rows' }, ...top.map((t, k) => h('div', { class: 'monster-row' },
    select(itemOpts.length ? itemOpts : [['', '(add items first)']], t.item, (v) => (t.item = v), { 'aria-label': `Item ${k + 1}` }),
    h('label', { class: 'monster-inline' }, 'Up to', numberInput(t.count, (v) => (t.count = Math.max(1, Math.round(v))), { step: 1, min: 1, class: 'db-num' })),
    h('button', { type: 'button', class: 'mini-btn', 'aria-label': `Remove item ${k + 1}`, onclick: () => { top.splice(k, 1); if (!top.length) delete d.careTopUp; rerender(); } }, '✕'))),
  h('button', { type: 'button', class: 'btn', disabled: !itemOpts.length, onclick: () => { (d.careTopUp ??= top).push({ item: itemOpts[0][0], count: 5 }); rerender(); } }, '+ Add item'));
  return [
    h('section', { class: 'db-section' }, h('h3', {}, 'Starters'), starters,
      h('div', { class: 'field-row' },
        field('Starting level', numberInput(d.starterLevel ?? 5, (v) => { const n = Math.max(1, Math.min(100, Math.round(v))); if (n === 5) delete d.starterLevel; else d.starterLevel = n; }, { step: 1, min: 1, max: 100 })),
        field('Line after choosing', textInput(d.intro ?? '', (v) => { if (v.trim()) d.intro = v.trim(); else delete d.intro; }, { placeholder: 'Welcome to Willowby, {name}!' }), '{name}: the player’s name.')),
      h('p', { class: 'note' }, 'A new game asks the player to pick one of these before anything else.')),
    h('section', { class: 'db-section' }, h('h3', {}, 'Catching'), capture,
      h('p', { class: 'note' }, 'Items (Database → Items) that catch a wild creature when thrown from the Bag in battle. Potions (consumables that restore health) heal creatures.')),
    h('section', { class: 'db-section' }, h('h3', {}, 'Care Center'), topUp,
      h('p', { class: 'note' }, 'The Monster → Care Center command heals every creature and tops the bag up to these counts.')),
    h('section', { class: 'db-section' }, h('h3', {}, 'Battle intro'),
      pictureField(store, 'The hero from behind', d.playerBack, (v) => { if (v) d.playerBack = v; else delete d.playerBack; }, 'None: the hero’s character, facing away.', 'hero_back'),
      h('p', { class: 'note' }, 'Shown at the start of every battle; the hero slides off to the left as your first creature’s ball flies in. A trainer’s own picture is set in their Monster → Trainer battle command.')),
  ];
}

export function monsterTab(tab: MonsterTab, store: EditorStore, w: MonsterWork, rerender: () => void): HTMLElement[] {
  switch (tab) {
    case 'creatures': return creaturesTab(store, w, rerender);
    case 'moves': return movesTab(w, rerender);
    case 'monTypes': return typesTab(w, rerender);
    case 'encounters': return encountersTab(store, w, rerender);
    case 'monSetup': return setupTab(store, w, rerender);
  }
}
