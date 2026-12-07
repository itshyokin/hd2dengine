/**
 * Monster battles (Update 166): the rules only, no drawing. The screen sends an action in and gets back a list of
 * events to show, so a server could run the same code later for co-op or PvP.
 *
 *   stat = floor((2·base + iv)·L / 100) + 5, HP = floor((2·base + iv)·L / 100) + L + 10; EXP for a level = level³
 *   damage = ((2L/5 + 2)·power·A/D) / 50 + 2, × 1.5 same type, × the chart, × 1.5 critical (1 in 24), × 0.85–1
 */
import { MAX_LEVEL, MAX_MOVES, MAX_TEAM, MON_STATS, MON_STAT_NAMES, type MonStat, type MonStats, type MonsterData, type MoveDef, type OwnedMonster, type SpeciesDef } from './data';

export type Rng = () => number;

export type Side = 'player' | 'foe';
export type BattleKind = 'wild' | 'trainer';
export type Outcome = 'win' | 'lose' | 'run' | 'caught';

export type MonEvent =
  | { t: 'text'; text: string; anim?: { side: Side; type: string; category: string; move?: string } }
  | { t: 'hit'; side: Side; eff: number; crit: boolean; dmg: number }
  | { t: 'hp'; side: Side; hp: number; max: number; level?: number }
  | { t: 'stat'; side: Side; up: boolean }
  | { t: 'faint'; side: Side }
  | { t: 'send'; side: Side; uid: string }
  | { t: 'exp'; uid: string; gained: number; levels: number }
  | { t: 'learn'; uid: string; move: string }
  | { t: 'catch'; shakes: number; success: boolean }
  | { t: 'needSwitch' }
  | { t: 'end'; outcome: Outcome };

export type MonAction =
  | { type: 'move'; index: number }
  | { type: 'switch'; index: number }
  | { type: 'item'; item: string; kind: 'catch' | 'heal'; amount?: number; target?: number }
  | { type: 'run' };

const STRUGGLE: MoveDef = { id: 'struggle', name: 'Struggle', type: '', category: 'physical', power: 50, accuracy: 0, pp: 1 };

export interface MonBattle {
  kind: BattleKind;
  trainerName?: string;
  sides: Record<Side, { party: OwnedMonster[]; active: number; stages: Partial<Record<MonStat, number>> }>;
  /** Who has been out against the current foe (they share its EXP). */
  participants: Set<string>;
  over: boolean;
  outcome: Outcome | null;
  runAttempts: number;
  fainted: Set<string>;
}

export class MonsterRules {
  readonly species: Map<string, SpeciesDef>;
  readonly moves: Map<string, MoveDef>;
  private uid = Date.now() % 100000;

  constructor(readonly data: MonsterData, readonly rng: Rng = Math.random) {
    this.species = new Map(data.species.map((s) => [s.id, s]));
    this.moves = new Map(data.moves.map((m) => [m.id, m]));
  }

  private int(a: number, b: number): number { return a + Math.floor(this.rng() * (b - a + 1)); }
  sp(m: OwnedMonster): SpeciesDef { return this.species.get(m.species) ?? { id: m.species, name: m.species, types: [], base: { hp: 40, atk: 40, def: 40, spa: 40, spd: 40, spe: 40 }, catchRate: 100, baseExp: 50, learnset: [] }; }
  move(id: string): MoveDef | undefined { return this.moves.get(id); }

  /* ------------------------------------------------------------------ creatures */

  static expFor(level: number): number { return level ** 3; }

  /** A new creature: random IVs, full health, and the last 4 moves its learnset gives up to its level. */
  create(speciesId: string, level: number): OwnedMonster {
    const sp = this.species.get(speciesId);
    level = Math.max(1, Math.min(MAX_LEVEL, Math.round(level)));
    const ivs = Object.fromEntries(MON_STATS.map((k) => [k, this.int(0, 31)])) as MonStats;
    const known = [...new Set((sp?.learnset ?? []).filter(([l, id]) => l <= level && this.moves.has(id)).map(([, id]) => id))];
    // The most recently learnt last: keep the last four (a move learnt again later counts at its last level).
    const order = known.map((id) => ({ id, at: Math.max(...(sp?.learnset ?? []).filter(([l, x]) => x === id && l <= level).map(([l]) => l)) }))
      .sort((a, b) => a.at - b.at).map((x) => x.id);
    const m: OwnedMonster = {
      uid: `m${this.uid++}${Math.floor(this.rng() * 1e4)}`, species: speciesId, level, exp: MonsterRules.expFor(level), ivs, hp: 1,
      moves: order.slice(-MAX_MOVES).map((id) => ({ id, pp: this.move(id)!.pp })),
      care: { hunger: 80, thirst: 80, happiness: 70, groomed: 50 },
    };
    m.hp = this.stats(m).hp;
    return m;
  }

  stats(m: OwnedMonster): MonStats {
    const b = this.sp(m).base, L = m.level;
    const out = {} as MonStats;
    for (const k of MON_STATS) {
      const core = Math.floor(((2 * (b[k] ?? 40) + (m.ivs?.[k] ?? 0)) * L) / 100);
      out[k] = k === 'hp' ? core + L + 10 : core + 5;
    }
    return out;
  }

  name(m: OwnedMonster): string { return m.nickname || this.sp(m).name; }

  heal(m: OwnedMonster): void {
    m.hp = this.stats(m).hp;
    for (const mv of m.moves) mv.pp = this.move(mv.id)?.pp ?? mv.pp;
  }

  /** Give EXP (a battle, or later care activities): level ups and new moves; full move lists ask (a 'learn' event). */
  gainExp(m: OwnedMonster, amount: number): MonEvent[] {
    const ev: MonEvent[] = [];
    m.exp += amount;
    while (m.level < MAX_LEVEL && m.exp >= MonsterRules.expFor(m.level + 1)) {
      const before = this.stats(m).hp;
      m.level++;
      m.hp = Math.max(0, m.hp + this.stats(m).hp - before);
      ev.push({ t: 'text', text: `${this.name(m)} grew to Lv. ${m.level}!` });
      for (const [l, id] of this.sp(m).learnset) {
        if (l !== m.level || m.moves.some((x) => x.id === id) || !this.moves.has(id)) continue;
        if (m.moves.length < MAX_MOVES) {
          m.moves.push({ id, pp: this.move(id)!.pp });
          ev.push({ t: 'text', text: `${this.name(m)} learned ${this.move(id)!.name}!` });
        } else ev.push({ t: 'learn', uid: m.uid, move: id });
      }
    }
    return ev;
  }

  /** Forget the move in `slot` for `moveId`: the line to show. */
  learnMove(m: OwnedMonster, moveId: string, slot: number): string {
    const old = this.move(m.moves[slot]?.id)?.name ?? 'its move';
    m.moves[slot] = { id: moveId, pp: this.move(moveId)?.pp ?? 10 };
    return `${this.name(m)} forgot ${old} and learned ${this.move(moveId)?.name ?? moveId}!`;
  }

  /** The chart: attacker type against the defender's types (pairs not listed ×1). */
  effectiveness(type: string, defender: string[]): number {
    const row = this.data.chart[type] ?? {};
    return defender.reduce((x, d) => x * (row[d] ?? 1), 1);
  }

  /* ------------------------------------------------------------------ battles */

  start(kind: BattleKind, team: OwnedMonster[], foes: OwnedMonster[], trainerName?: string): MonBattle {
    const b: MonBattle = {
      kind, trainerName,
      sides: { player: { party: team, active: Math.max(0, team.findIndex((m) => m.hp > 0)), stages: {} }, foe: { party: foes, active: 0, stages: {} } },
      participants: new Set(), over: false, outcome: null, runAttempts: 0, fainted: new Set(),
    };
    b.participants.add(this.active(b, 'player').uid);
    return b;
  }

  active(b: MonBattle, side: Side): OwnedMonster { return b.sides[side].party[b.sides[side].active]; }
  private label(b: MonBattle, side: Side): string {
    const n = this.name(this.active(b, side));
    return side === 'player' ? n : b.kind === 'wild' ? `The wild ${n}` : `The foe's ${n}`;
  }
  private stage(s: number): number { return s >= 0 ? (2 + s) / 2 : 2 / (2 - s); }
  private eff(b: MonBattle, side: Side, stat: MonStat): number { return this.stats(this.active(b, side))[stat] * this.stage(b.sides[side].stages[stat] ?? 0); }

  /** The foe's choice: hard-hitting and super-effective moves weigh more, with some randomness. */
  private foeChoice(b: MonBattle): MonAction | { type: 'struggle' } {
    const me = this.active(b, 'foe'), them = this.active(b, 'player');
    const opts = me.moves.map((m, i) => ({ i, m })).filter(({ m }) => m.pp > 0 && this.moves.has(m.id));
    if (!opts.length) return { type: 'struggle' };
    const themTypes = this.sp(them).types;
    const w = opts.map(({ m }) => { const mv = this.move(m.id)!; return mv.category === 'status' ? 0.6 : (mv.power / 40) * this.effectiveness(mv.type, themTypes) + 0.2; });
    let r = this.rng() * w.reduce((a, c) => a + c, 0);
    for (let k = 0; k < opts.length; k++) if ((r -= w[k]) <= 0) return { type: 'move', index: opts[k].i };
    return { type: 'move', index: opts[0].i };
  }

  /** One turn: the player's action (switches, items and running first), then moves by priority, then speed. */
  turn(b: MonBattle, action: MonAction): MonEvent[] {
    const ev: MonEvent[] = [];
    const foeAct = this.foeChoice(b);
    if (action.type === 'run') {
      if (b.kind !== 'wild') { ev.push({ t: 'text', text: 'No! There’s no running from a trainer battle!' }); return ev; }
      b.runAttempts++;
      const odds = (this.eff(b, 'player', 'spe') * 128) / Math.max(1, this.eff(b, 'foe', 'spe')) + 30 * b.runAttempts;
      if (odds >= 256 || this.rng() * 256 < odds) { ev.push({ t: 'text', text: 'Got away safely!' }); return this.end(b, ev, 'run'); }
      ev.push({ t: 'text', text: 'Can’t escape!' });
    } else if (action.type === 'switch') ev.push(...this.doSwitch(b, 'player', action.index, true));
    else if (action.type === 'item') { ev.push(...this.useItem(b, action)); if (b.over) return ev; }

    const order: [Side, MonAction | { type: 'struggle' }][] = [];
    if (action.type === 'move') order.push(['player', action]);
    order.push(['foe', foeAct]);
    if (order.length === 2) {
      const pr = (s: Side, a: MonAction | { type: 'struggle' }) => {
        if (a.type !== 'move') return 0;
        const slot = this.active(b, s).moves[a.index];
        return slot && slot.pp > 0 ? this.move(slot.id)?.priority ?? 0 : 0;
      };
      const p = pr('player', action), f = pr('foe', foeAct);
      const ps = this.eff(b, 'player', 'spe'), fs = this.eff(b, 'foe', 'spe');
      if (f > p || (f === p && (fs > ps || (fs === ps && this.rng() < 0.5)))) order.reverse();
    }
    for (const [side, act] of order) {
      if (b.over) break;
      if (this.active(b, side).hp <= 0) continue;
      ev.push(...this.doMove(b, side, act));
      ev.push(...this.checkFaints(b));
    }
    return ev;
  }

  private doMove(b: MonBattle, side: Side, act: MonAction | { type: 'struggle' }): MonEvent[] {
    const ev: MonEvent[] = [];
    const other: Side = side === 'player' ? 'foe' : 'player';
    const user = this.active(b, side), target = this.active(b, other);
    let mv: MoveDef = STRUGGLE, struggle = act.type !== 'move';
    if (act.type === 'move') {
      const slot = user.moves[act.index], def = slot && this.move(slot.id);
      if (!slot || !def || slot.pp <= 0) struggle = true;
      else { slot.pp--; mv = def; }
    }
    if (struggle) { mv = STRUGGLE; ev.push({ t: 'text', text: `${this.label(b, side)} has no moves left!` }); }
    ev.push({ t: 'text', text: `${this.label(b, side)} used ${mv.name}!`, anim: { side, type: mv.type, category: mv.category, move: mv.id } });
    if (mv.accuracy && this.rng() * 100 >= mv.accuracy) { ev.push({ t: 'text', text: `${this.label(b, side)}'s attack missed!` }); return ev; }
    if (mv.category === 'status') {
      const e = mv.effect;
      if (!e) { ev.push({ t: 'text', text: 'But nothing happened!' }); return ev; }
      const ts: Side = e.target === 'self' ? side : other;
      const st = b.sides[ts].stages, cur = st[e.stat] ?? 0, next = Math.max(-6, Math.min(6, cur + e.stages));
      const nm = MON_STAT_NAMES[e.stat];
      if (next === cur) ev.push({ t: 'text', text: `${this.label(b, ts)}'s ${nm} won't go any ${e.stages > 0 ? 'higher' : 'lower'}!` });
      else {
        st[e.stat] = next;
        ev.push({ t: 'stat', side: ts, up: e.stages > 0 });
        ev.push({ t: 'text', text: `${this.label(b, ts)}'s ${nm} ${Math.abs(e.stages) > 1 ? 'sharply ' : ''}${e.stages > 0 ? 'rose' : 'fell'}!` });
      }
      return ev;
    }
    const phys = mv.category === 'physical';
    const A = this.eff(b, side, phys ? 'atk' : 'spa'), D = this.eff(b, other, phys ? 'def' : 'spd');
    const eff = mv.type ? this.effectiveness(mv.type, this.sp(target).types) : 1;
    if (eff === 0) { ev.push({ t: 'text', text: `It doesn't affect ${this.label(b, other)}…` }); return ev; }
    const crit = this.rng() < 1 / 24;
    let dmg = (((2 * user.level) / 5 + 2) * mv.power * (A / Math.max(1, D))) / 50 + 2;
    dmg *= (mv.type && this.sp(user).types.includes(mv.type) ? 1.5 : 1) * eff * (crit ? 1.5 : 1) * (0.85 + this.rng() * 0.15);
    dmg = Math.max(1, Math.floor(dmg));
    target.hp = Math.max(0, target.hp - dmg);
    ev.push({ t: 'hit', side: other, eff, crit, dmg });
    ev.push({ t: 'hp', side: other, hp: target.hp, max: this.stats(target).hp });
    if (crit) ev.push({ t: 'text', text: 'A critical hit!' });
    if (eff > 1) ev.push({ t: 'text', text: 'It’s super effective!' });
    if (eff < 1) ev.push({ t: 'text', text: 'It’s not very effective…' });
    if (struggle) {
      user.hp = Math.max(0, user.hp - Math.ceil(this.stats(user).hp / 4));
      ev.push({ t: 'hp', side, hp: user.hp, max: this.stats(user).hp });
      ev.push({ t: 'text', text: `${this.label(b, side)} is hit with recoil!` });
    }
    return ev;
  }

  /** EXP for beating `foe`: floor(baseExp · level / 7), ×1.5 from a trainer. */
  expFrom(b: MonBattle, foe: OwnedMonster): number {
    return Math.floor(((this.sp(foe).baseExp * foe.level) / 7) * (b.kind === 'trainer' ? 1.5 : 1));
  }

  private checkFaints(b: MonBattle): MonEvent[] {
    const ev: MonEvent[] = [];
    const foe = this.active(b, 'foe');
    if (foe.hp <= 0 && !b.fainted.has(foe.uid)) {
      b.fainted.add(foe.uid);
      ev.push({ t: 'faint', side: 'foe' }, { t: 'text', text: `${this.label(b, 'foe')} fainted!` });
      // Shared between everyone that fought it and is still standing.
      const earners = b.sides.player.party.filter((m) => b.participants.has(m.uid) && m.hp > 0);
      const total = this.expFrom(b, foe);
      for (const m of earners) {
        const share = Math.max(1, Math.floor(total / earners.length));
        ev.push({ t: 'text', text: `${this.name(m)} gained ${share} Exp. Points!` });
        const before = m.level, lv = this.gainExp(m, share);
        ev.push({ t: 'exp', uid: m.uid, gained: share, levels: m.level - before });
        ev.push(...lv);
        if (m.level !== before && m === this.active(b, 'player')) ev.push({ t: 'hp', side: 'player', hp: m.hp, max: this.stats(m).hp, level: m.level });
      }
      const next = b.sides.foe.party.findIndex((m) => m.hp > 0);
      if (next === -1) {
        if (b.kind === 'trainer') ev.push({ t: 'text', text: `You defeated ${b.trainerName}!` });
        return this.end(b, ev, 'win');
      }
      b.participants = new Set([this.active(b, 'player').uid]);
      ev.push({ t: 'text', text: `${b.trainerName} is about to send out ${this.name(b.sides.foe.party[next])}.` });
      ev.push(...this.doSwitch(b, 'foe', next, false));
    }
    const me = this.active(b, 'player');
    if (me.hp <= 0 && !b.fainted.has(me.uid)) {
      b.fainted.add(me.uid);
      ev.push({ t: 'faint', side: 'player' }, { t: 'text', text: `${this.name(me)} fainted!` });
      if (!b.sides.player.party.some((m) => m.hp > 0)) {
        ev.push({ t: 'text', text: 'You have no creatures left that can fight!' });
        ev.push({ t: 'text', text: 'You hurried back to the Care Center…' });
        return this.end(b, ev, 'lose');
      }
      ev.push({ t: 'needSwitch' });
    }
    return ev;
  }

  private doSwitch(b: MonBattle, side: Side, index: number, voluntary: boolean): MonEvent[] {
    const ev: MonEvent[] = [];
    const s = b.sides[side];
    if (side === 'player' && voluntary) ev.push({ t: 'text', text: `That's enough, ${this.name(this.active(b, side))}! Come back!` });
    s.active = index;
    s.stages = {};
    const m = this.active(b, side);
    b.fainted.delete(m.uid);
    if (side === 'player') b.participants.add(m.uid);
    ev.push({ t: 'send', side, uid: m.uid });
    ev.push({ t: 'text', text: side === 'player' ? `Go! ${this.name(m)}!` : `${b.trainerName} sent out ${this.name(m)}!` });
    return ev;
  }

  /** After a 'needSwitch' event: the next creature out (doesn't use up a turn). */
  forcedSwitch(b: MonBattle, index: number): MonEvent[] { return this.doSwitch(b, 'player', index, false); }

  /** Catch chance: a = (3·max − 2·hp)·rate / (3·max), chance = min(1, a/255); four shake checks of chance^¼. */
  catchShakes(foe: OwnedMonster): number {
    const max = this.stats(foe).hp;
    const a = ((3 * max - 2 * foe.hp) * this.sp(foe).catchRate) / (3 * max);
    const p = Math.pow(Math.min(1, a / 255), 1 / 4);
    let shakes = 0;
    while (shakes < 4 && this.rng() < p) shakes++;
    return shakes;
  }

  private useItem(b: MonBattle, a: Extract<MonAction, { type: 'item' }>): MonEvent[] {
    const ev: MonEvent[] = [];
    if (a.kind === 'heal') {
      const m = b.sides.player.party[a.target ?? b.sides.player.active];
      if (!m) return ev;
      const max = this.stats(m).hp, healed = Math.min(a.amount ?? 20, max - m.hp);
      m.hp += healed;
      ev.push({ t: 'text', text: `You used ${a.item} on ${this.name(m)}!` });
      if (m === this.active(b, 'player')) ev.push({ t: 'hp', side: 'player', hp: m.hp, max });
      ev.push({ t: 'text', text: `${this.name(m)} recovered ${healed} HP!` });
      return ev;
    }
    if (b.kind !== 'wild') { ev.push({ t: 'text', text: 'You can’t catch another trainer’s creature!' }); return ev; }
    ev.push({ t: 'text', text: `You threw a ${a.item}!` });
    const foe = this.active(b, 'foe'), shakes = this.catchShakes(foe), success = shakes === 4;
    ev.push({ t: 'catch', shakes: Math.min(3, shakes), success });
    if (success) { ev.push({ t: 'text', text: `Gotcha! ${this.name(foe)} was caught!` }); return this.end(b, ev, 'caught'); }
    ev.push({ t: 'text', text: ['Oh no! It broke free!', 'Argh! Almost had it!', 'Aaah! It was so close!', 'Shoot! So close!'][shakes] });
    return ev;
  }

  private end(b: MonBattle, ev: MonEvent[], outcome: Outcome): MonEvent[] {
    b.over = true; b.outcome = outcome;
    b.fainted.clear();
    ev.push({ t: 'end', outcome });
    return ev;
  }

  /* ------------------------------------------------------------------ the collection */

  /** A caught or given creature: into the team, or storage when the team is full. Returns where it went. */
  keep(team: OwnedMonster[], storage: OwnedMonster[], m: OwnedMonster): 'team' | 'storage' {
    if (team.length < MAX_TEAM) { team.push(m); return 'team'; }
    storage.push(m);
    return 'storage';
  }

  /** A wild creature from a table (weights), at a level in its range. */
  wild(rows: { species: string; min: number; max: number; weight: number }[]): OwnedMonster | null {
    const ok = rows.filter((r) => this.species.has(r.species) && r.weight > 0);
    if (!ok.length) return null;
    let r = this.rng() * ok.reduce((a, x) => a + x.weight, 0);
    let pick = ok[0];
    for (const x of ok) if ((r -= x.weight) <= 0) { pick = x; break; }
    const lo = Math.max(1, Math.min(pick.min, pick.max)), hi = Math.max(lo, pick.max);
    return this.create(pick.species, this.int(lo, hi));
  }
}
