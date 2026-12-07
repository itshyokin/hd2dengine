/**
 * Battle animations for monster collecting (Update 169), drawn over the Pocket battle screen: trainers and the hero
 * sliding away, balls thrown in to send creatures out, the catch (thrown, the creature drawn in, wobbles, held or
 * broken out of) and move effects (String Shot's string, flames, bubbles, leaves, sparks…). Each call starts its
 * animation and returns how many seconds it takes, so the battle can wait for it.
 */
import type { BattleScreen } from '../../ui/BattleScreen';

/** How a move looks. auto: physical moves lunge, special ones throw an orb in their type's colour, status ones glow. */
export type MoveFx = 'auto' | 'contact' | 'string' | 'orb' | 'beam' | 'leaves' | 'flames' | 'bubbles' | 'sparks' | 'rocks' | 'wind' | 'glow' | 'none';
export const MOVE_FX: [MoveFx, string][] = [
  ['auto', 'Automatic (by type: grass leaves, fire flames, water bubbles…; else lunge, orb or glow)'], ['contact', 'Lunge (contact)'], ['string', 'String (String Shot)'],
  ['orb', 'Orb'], ['beam', 'Beam'], ['leaves', 'Leaves'], ['flames', 'Flames'], ['bubbles', 'Bubbles'], ['sparks', 'Lightning'],
  ['rocks', 'Falling rocks'], ['wind', 'Wind'], ['glow', 'Glow (on itself)'], ['none', 'None'],
];

/**
 * Update 170: "Automatic" by type as well as kind: grass throws leaves, fire flames, water bubbles, electric lightning,
 * rock and ground rocks, flying wind, a bug's status move string; other physical moves lunge, special ones an orb,
 * status ones glow.
 */
export function autoFx(type: string, category: string): MoveFx {
  const t = type.toLowerCase();
  if (category === 'status') return t === 'bug' ? 'string' : 'glow';
  if (t === 'grass') return 'leaves';
  if (t === 'rock' || t === 'ground') return 'rocks';
  if (category === 'physical') return 'contact';
  const byType: Record<string, MoveFx> = { fire: 'flames', water: 'bubbles', electric: 'sparks', flying: 'wind', ice: 'beam', psychic: 'beam' };
  return byType[t] ?? 'orb';
}

interface Box { x: number; y: number; w: number; h: number }
const cx = (b: Box) => b.x + b.w / 2, cy = (b: Box) => b.y + b.h / 2;

export class MonsterFx {
  /** The ball of the catch, kept between its steps. */
  private caught: HTMLElement | null = null;
  constructor(private readonly screen: BattleScreen) {}

  private get root(): HTMLElement { return this.screen.element; }
  private rel(el: Element): Box {
    const r = el.getBoundingClientRect(), o = this.root.getBoundingClientRect();
    return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
  }
  private pic(key: string): HTMLCanvasElement | null { return this.screen.parts(key)?.pic ?? null; }
  private add<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    el.className = `mfx ${cls}`;
    this.root.append(el);
    return el;
  }
  private place(el: HTMLElement, x: number, y: number, w: number, h = w): void {
    Object.assign(el.style, { left: `${x - w / 2}px`, top: `${y - h / 2}px`, width: `${w}px`, height: `${h}px` });
  }
  /** Gone after `s` seconds. */
  private drop(el: Element, s: number): void { setTimeout(() => el.remove(), s * 1000); }
  private get unit(): number { return Math.max(6, this.root.clientHeight / 100); }

  /** Remove everything drawn (the battle closing). */
  clear(): void { for (const el of this.root.querySelectorAll('.mfx')) el.remove(); this.caught = null; }

  /* ------------------------------------------------------------------ hiding and showing */

  /** A creature not out yet: no picture and no info block. */
  hide(key: string): void {
    const p = this.screen.parts(key);
    if (!p) return;
    p.pic.style.opacity = '0';
    p.block.style.visibility = 'hidden';
    this.shadow(key, false);
  }
  /** The creature's shadow on the ground (gone while it's in a ball). */
  private shadow(key: string, on: boolean): void {
    const sh = this.screen.parts(key)?.el.querySelector<HTMLElement>('.bf-shadow');
    if (sh) sh.style.opacity = on ? '' : '0';
  }
  showBlock(key: string): void { const p = this.screen.parts(key); if (p) p.block.style.visibility = ''; }

  /** Out of its ball: grows from a flash of white. */
  private appear(key: string): number {
    const p = this.screen.parts(key);
    if (!p) return 0;
    const base = getComputedStyle(p.pic).transform, t = base === 'none' ? '' : base;
    p.pic.style.opacity = '';
    this.shadow(key, true);
    p.pic.animate([{ transform: `${t} scale(0.05)`, filter: 'brightness(6)' }, { transform: `${t} scale(1.08)`, filter: 'brightness(2.5)', offset: 0.6 }, { transform: t || 'none', filter: 'none' }], { duration: 420, easing: 'ease-out' });
    this.showBlock(key);
    return 0.45;
  }

  /* ------------------------------------------------------------------ people */

  /**
   * A person standing where a creature will be: the foe's trainer (facing us) or the hero seen from behind. Their feet
   * where the creature's are, about as tall as `tall` of the screen.
   */
  figure(key: string, picture: HTMLCanvasElement, tall: number): HTMLElement | null {
    const p = this.pic(key);
    if (!p) return null;
    const b = this.rel(p), h = this.root.clientHeight * tall, w = (h * picture.width) / Math.max(1, picture.height);
    const cv = document.createElement('canvas');
    cv.width = picture.width; cv.height = picture.height;
    cv.getContext('2d')!.drawImage(picture, 0, 0);
    cv.className = 'mfx mfx-figure';
    Object.assign(cv.style, { left: `${cx(b) - w / 2}px`, top: `${b.y + b.h - h}px`, width: `${w}px`, height: `${h}px` });
    this.root.append(cv);
    return cv;
  }

  /** Off the edge of the screen (dir 1: right, -1: left). */
  slideOff(el: HTMLElement | null, dir: 1 | -1): number {
    if (!el) return 0;
    const far = this.root.clientWidth;
    el.animate([{ transform: 'none' }, { transform: `translateX(${dir * far * 0.75}px)` }], { duration: 600, easing: 'ease-in', fill: 'forwards' });
    this.drop(el, 0.65);
    return 0.65;
  }

  /* ------------------------------------------------------------------ balls */

  private ball(size: number): HTMLElement {
    const el = this.add('div', 'mfx-ball');
    el.innerHTML = '<i></i>';
    el.style.width = el.style.height = `${size}px`;
    return el;
  }
  /** Along an arc from a to b (peak `lift` above the higher end), spinning. */
  private arc(el: HTMLElement, ax: number, ay: number, bx: number, by: number, lift: number, ms: number, spin = 720): Animation {
    const frames: Keyframe[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10, x = ax + (bx - ax) * t, y = ay + (by - ay) * t - Math.sin(t * Math.PI) * lift;
      frames.push({ transform: `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${spin * t}deg)` });
    }
    Object.assign(el.style, { left: '0', top: '0' });
    return el.animate(frames, { duration: ms, easing: 'linear', fill: 'forwards' });
  }
  /** A ring of light at a point. */
  private burst(x: number, y: number, color: string, size: number): void {
    const el = this.add('div', 'mfx-burst');
    el.style.setProperty('--c', color);
    this.place(el, x, y, size);
    el.animate([{ transform: 'scale(0.2)', opacity: 1 }, { transform: 'scale(1.6)', opacity: 0 }], { duration: 450, easing: 'ease-out', fill: 'forwards' });
    this.drop(el, 0.5);
  }

  /** A ball flies in from one side and opens: the creature comes out. */
  ballIn(from: 'left' | 'right', key: string): number {
    const p = this.pic(key);
    if (!p) return 0;
    const b = this.rel(p), u = this.unit, W = this.root.clientWidth;
    const tx = cx(b), ty = b.y + b.h * 0.55;
    const el = this.ball(u * 5.5);
    this.arc(el, from === 'left' ? -u * 4 : W + u * 4, ty + u * 10, tx, ty, u * 18, 650, from === 'left' ? 900 : -900);
    setTimeout(() => { el.remove(); this.burst(tx, ty, '#fff', u * 22); this.appear(key); }, 650);
    return 1.1;
  }

  /** Called back: drawn into its ball in a red light. */
  recall(key: string): number {
    const p = this.pic(key);
    if (!p) return 0;
    const base = getComputedStyle(p).transform, t = base === 'none' ? '' : base;
    p.animate([{ transform: t || 'none', filter: 'none' }, { transform: `${t} scale(0.05)`, filter: 'brightness(0.6) sepia(1) hue-rotate(-50deg) saturate(6)' }], { duration: 420, easing: 'ease-in', fill: 'forwards' });
    return 0.5;
  }

  /* ------------------------------------------------------------------ catching */

  /** Thrown at the wild creature, which is drawn inside; the ball drops to the ground. */
  catchStart(key: string): number {
    const p = this.pic(key);
    if (!p) return 0;
    this.caught?.remove();
    const b = this.rel(p), u = this.unit, H = this.root.clientHeight;
    const tx = cx(b), ty = b.y + b.h * 0.4, floor = b.y + b.h - u * 2.5;
    const el = this.caught = this.ball(u * 5.5);
    this.arc(el, u * 10, H * 0.8, tx, ty, u * 20, 700, 1080);
    setTimeout(() => {
      this.burst(tx, ty, '#fff', u * 20);
      const base = getComputedStyle(p).transform, t = base === 'none' ? '' : base;
      p.animate([{ transform: t || 'none', filter: 'brightness(5)' }, { transform: `${t} scale(0.05)`, filter: 'brightness(5)', opacity: 0 }], { duration: 380, easing: 'ease-in', fill: 'forwards' });
      this.shadow(key, false);
    }, 700);
    setTimeout(() => {
      el.animate([
        { transform: `translate(${tx}px, ${ty}px) translate(-50%, -50%)` },
        { transform: `translate(${tx}px, ${floor}px) translate(-50%, -50%)`, offset: 0.6, easing: 'ease-out' },
        { transform: `translate(${tx}px, ${floor - u * 3}px) translate(-50%, -50%)`, offset: 0.8, easing: 'ease-in' },
        { transform: `translate(${tx}px, ${floor}px) translate(-50%, -50%)` },
      ], { duration: 500, easing: 'ease-in', fill: 'forwards' });
    }, 1150);
    return 1.85;
  }

  /** The ball rocks once. */
  wobble(): number {
    const el = this.caught;
    if (!el) return 0;
    const at = getComputedStyle(el).transform;
    const t = at === 'none' ? '' : at;
    el.animate([{ transform: t }, { transform: `${t} rotate(-28deg)`, offset: 0.25 }, { transform: `${t} rotate(22deg)`, offset: 0.6 }, { transform: t }], { duration: 650, easing: 'ease-in-out' });
    return 1.0;
  }

  /** Held (the ball darkens and sparkles) or broken out of (the creature is back). */
  catchEnd(success: boolean, key: string): number {
    const el = this.caught, p = this.pic(key);
    this.caught = null;
    if (!el) return 0;
    const b = this.rel(el), u = this.unit;
    if (success) {
      el.classList.add('held');
      for (let i = 0; i < 3; i++) {
        const s = this.add('div', 'mfx-star');
        s.textContent = '✦';
        this.place(s, cx(b), cy(b), u * 3);
        const dx = (i - 1) * u * 6, dy = -u * (5 + (i % 2) * 2);
        s.animate([{ transform: 'translate(0,0) scale(0.3)', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(1)`, opacity: 0 }], { duration: 700, easing: 'ease-out', fill: 'forwards' });
        this.drop(s, 0.75);
      }
      // The ball stays where it fell until the battle closes.
      return 0.8;
    }
    el.remove();
    this.burst(cx(b), cy(b), '#fff', u * 20);
    if (p) {
      p.getAnimations().forEach((a) => a.cancel());
      this.shadow(key, true);
      const base = getComputedStyle(p).transform, t = base === 'none' ? '' : base;
      p.animate([{ transform: `${t} scale(0.05)`, filter: 'brightness(5)' }, { transform: t || 'none', filter: 'none' }], { duration: 380, easing: 'ease-out' });
    }
    return 0.5;
  }

  /* ------------------------------------------------------------------ moves */

  /** A move's effect from one creature to the other. Returns when it lands (0: nothing drawn, lunge as before). */
  move(fx: MoveFx, from: string, to: string, color: string): number {
    const a = this.pic(from), b = this.pic(to);
    if (!a || !b || fx === 'contact' || fx === 'glow' || fx === 'none' || fx === 'auto') return 0;
    const A = this.rel(a), B = this.rel(b), u = this.unit;
    const ax = cx(A), ay = cy(A), bx = cx(B), by = cy(B);
    switch (fx) {
      case 'string': return this.strings(ax, ay, bx, by, B, u);
      case 'beam': return this.beam(ax, ay, bx, by, color, u);
      case 'orb': return this.flyMany(1, ax, ay, bx, by, u * 6, 'mfx-orb', color, 450, 0, u * 4);
      case 'leaves': return this.leaves(ax, ay, bx, by, B, u);
      case 'flames': return this.flyMany(5, ax, ay, bx, by, u * 3.6, 'mfx-flame', '#ff8a2a', 450, 60, u * 3);
      case 'bubbles': return this.flyMany(6, ax, ay, bx, by, u * 2.8, 'mfx-bubble', '#7cc8ff', 600, 70, u * 6);
      case 'sparks': return this.bolt(bx, B.y, by, u);
      case 'rocks': return this.rocks(bx, B.y, B.y + B.h * 0.7, u);
      case 'wind': return this.wind(bx, by, u);
    }
    return 0;
  }

  /** `n` pieces fly from a to b, one after another (`gap` ms apart), bobbing by up to `wave`. */
  private flyMany(n: number, ax: number, ay: number, bx: number, by: number, size: number, cls: string, color: string, ms: number, gap: number, wave: number, spin = 0): number {
    for (let i = 0; i < n; i++) {
      const el = this.add('div', cls);
      el.style.setProperty('--c', color);
      el.style.width = el.style.height = `${size}px`;
      el.style.opacity = '0';
      const lift = (i % 2 ? -1 : 1) * wave * (0.4 + ((i * 37) % 10) / 16);
      setTimeout(() => { el.style.opacity = ''; this.arc(el, ax, ay, bx, by, lift, ms, spin); }, i * gap);
      this.drop(el, (i * gap + ms) / 1000 + 0.05);
    }
    const land = (gap * (n - 1) + ms) / 1000;
    setTimeout(() => this.burst(bx, by, color, size * 4), land * 1000);
    return land;
  }

  private svg(): SVGSVGElement {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'mfx mfx-svg');
    s.setAttribute('width', String(this.root.clientWidth));
    s.setAttribute('height', String(this.root.clientHeight));
    this.root.append(s);
    return s;
  }
  private path(s: SVGSVGElement, d: string, stroke: string, width: number): SVGPathElement {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d); p.setAttribute('fill', 'none'); p.setAttribute('stroke', stroke);
    p.setAttribute('stroke-width', String(width)); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    s.append(p);
    return p;
  }

  /**
   * String Shot: silk sprays from the attacker's mouth in quick white bursts along a wavy stream, then winds round
   * the target in loops that tighten and hold before fading.
   */
  private strings(ax: number, ay: number, bx: number, by: number, B: Box, u: number): number {
    const s = this.svg();
    s.style.filter = `drop-shadow(0 0 ${u * 0.4}px rgba(255,255,255,0.9))`;
    const mx = ax + (bx - ax) * 0.15, my = ay + (by - ay) * 0.15 - u * 2;
    // Three strands, each a wavy line drawn on in a burst, one after another.
    for (let k = 0; k < 3; k++) {
      const amp = u * (1.2 + k * 0.5), ph = k * 1.7, pts: string[] = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24, x = mx + (bx - mx) * t, y = my + (by - my) * t - Math.sin(t * Math.PI) * u * 3 + Math.sin(t * Math.PI * 5 + ph) * amp * (1 - t * 0.6);
        pts.push(`${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`);
      }
      const p = this.path(s, pts.join(' '), '#ffffff', Math.max(2, u * 0.45));
      const len = p.getTotalLength();
      p.style.strokeDasharray = `${len}`;
      p.animate([{ strokeDashoffset: len, opacity: 1 }, { strokeDashoffset: 0, opacity: 1, offset: 0.45 }, { strokeDashoffset: 0, opacity: 1, offset: 0.7 }, { strokeDashoffset: -len, opacity: 0.6 }],
        { duration: 900, delay: k * 140, easing: 'ease-out', fill: 'both' });
    }
    // Wound round: loops round the target, each drawn on, tightening.
    const rx = Math.max(u * 4, B.w * 0.42), ry = Math.max(u * 2, B.h * 0.2);
    for (let k = 0; k < 5; k++) {
      const y = B.y + B.h * (0.3 + k * 0.13), tilt = (k % 2 ? 1 : -1) * u * 1.2;
      const p = this.path(s, `M${bx - rx} ${y - tilt} C ${bx - rx * 0.4} ${y + ry} ${bx + rx * 0.4} ${y + ry} ${bx + rx} ${y + tilt} C ${bx + rx * 0.4} ${y - ry} ${bx - rx * 0.4} ${y - ry} ${bx - rx} ${y - tilt}`, '#f6f6ff', Math.max(1.5, u * 0.38));
      const len = p.getTotalLength();
      p.style.strokeDasharray = `${len}`;
      p.style.transformOrigin = `${bx}px ${y}px`;
      p.animate([{ strokeDashoffset: len, transform: 'scale(1.35)' }, { strokeDashoffset: 0, transform: 'scale(1)' }], { duration: 320, delay: 560 + k * 70, easing: 'ease-out', fill: 'both' });
    }
    s.animate([{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1900, fill: 'forwards' });
    this.drop(s, 1.95);
    return 0.75;
  }

  /**
   * Leafage / Razor Leaf: sharp leaves spin out in a fan, curve in from different sides and slice into the target
   * (a cut flash at each).
   */
  private leaves(ax: number, ay: number, bx: number, by: number, B: Box, u: number): number {
    const n = 7, size = u * 5.6, ms = 520, gap = 55;
    for (let i = 0; i < n; i++) {
      const el = this.add('div', 'mfx-leaf');
      el.style.width = `${size}px`; el.style.height = `${size * 0.55}px`;
      el.style.opacity = '0';
      const spread = (i - (n - 1) / 2) / ((n - 1) / 2), tx = bx + spread * B.w * 0.25, ty = by + ((i * 53) % 7 - 3) * u * 0.5;
      const lift = spread * u * 9 + u * 6;
      setTimeout(() => { el.style.opacity = ''; this.arc(el, ax, ay - u, tx, ty, lift, ms, 1080 * (i % 2 ? 1 : -1)); }, i * gap);
      setTimeout(() => this.slash(tx, ty, u), i * gap + ms);
      this.drop(el, (i * gap + ms) / 1000 + 0.03);
    }
    return (gap * (n - 1) + ms) / 1000;
  }
  /** A quick white cut across a point. */
  private slash(x: number, y: number, u: number): void {
    const el = this.add('div', 'mfx-slash');
    this.place(el, x, y, u * 6, u * 0.6);
    el.style.rotate = `${(Math.random() * 90 - 45).toFixed(0)}deg`;
    el.animate([{ transform: 'scaleX(0.1)', opacity: 1 }, { transform: 'scaleX(1)', opacity: 1, offset: 0.4 }, { transform: 'scaleX(1.1)', opacity: 0 }], { duration: 260, easing: 'ease-out', fill: 'forwards' });
    this.drop(el, 0.3);
  }

  private beam(ax: number, ay: number, bx: number, by: number, color: string, u: number): number {
    const s = this.svg();
    s.style.filter = `drop-shadow(0 0 ${u}px ${color})`;
    const p = this.path(s, `M${ax} ${ay} L${bx} ${by}`, color, u * 1.4);
    const core = this.path(s, `M${ax} ${ay} L${bx} ${by}`, '#fff', u * 0.5);
    for (const q of [p, core]) {
      const len = q.getTotalLength();
      q.style.strokeDasharray = `${len}`;
      q.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 280, easing: 'ease-out', fill: 'both' });
    }
    s.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], { duration: 650, fill: 'forwards' });
    this.drop(s, 0.7);
    setTimeout(() => this.burst(bx, by, color, u * 14), 280);
    return 0.35;
  }

  /** Lightning strikes the target from above. */
  private bolt(x: number, top: number, y: number, u: number): number {
    const s = this.svg();
    s.style.filter = `drop-shadow(0 0 ${u * 0.8}px #ffe94a)`;
    const y0 = Math.max(0, top - u * 18), pts = [`M${x + u} ${y0}`];
    for (let i = 1; i <= 5; i++) pts.push(`L${x + (i % 2 ? -u * 2.2 : u * 1.8)} ${y0 + ((y - y0) * i) / 5}`);
    this.path(s, pts.join(' '), '#fff27a', u * 0.9);
    s.animate([{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 0.2, offset: 0.3 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }], { duration: 500, fill: 'forwards' });
    this.drop(s, 0.55);
    setTimeout(() => this.burst(x, y, '#ffe94a', u * 16), 60);
    return 0.4;
  }

  private rocks(x: number, top: number, y: number, u: number): number {
    for (let i = 0; i < 3; i++) {
      const el = this.add('div', 'mfx-rock');
      const sz = u * (3 + i);
      const dx = (i - 1) * u * 4;
      this.place(el, x + dx, y, sz);
      el.animate([{ transform: `translateY(${top - y - u * 22}px)`, opacity: 1 }, { transform: 'translateY(0)', opacity: 1, offset: 0.7 }, { transform: `translateY(${-u * 2}px)`, opacity: 1, offset: 0.85 }, { transform: 'translateY(0)', opacity: 0 }], { duration: 520, delay: i * 90, easing: 'ease-in', fill: 'both' });
      this.drop(el, 0.8);
    }
    return 0.5;
  }

  private wind(x: number, y: number, u: number): number {
    const s = this.svg();
    for (let k = 0; k < 3; k++) {
      const r = u * (4 + k * 2.5);
      const p = this.path(s, `M${x - r} ${y + k * u} A ${r} ${r * 0.5} 0 1 1 ${x + r * 0.8} ${y + k * u - r * 0.3}`, 'rgba(240,250,255,0.9)', u * 0.45);
      const len = p.getTotalLength();
      p.style.strokeDasharray = `${len}`;
      p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 380, delay: k * 70, easing: 'ease-out', fill: 'both' });
    }
    s.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], { duration: 700, fill: 'forwards' });
    this.drop(s, 0.75);
    return 0.45;
  }
}
