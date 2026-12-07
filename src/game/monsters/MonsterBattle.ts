/**
 * A monster battle on the screen (Update 166): 1 vs 1, Fight / Bag / Team / Run, on the engine's battle screen in its
 * Pocket Handheld layout. The rules (rules.ts) decide everything; this only asks the player and plays the events
 * back, one at a time, waiting for each line to be read.
 */
import type { Sfx } from '../../audio/sfx';
import type { BattleScreen, ChoiceItem, FighterView } from '../../ui/BattleScreen';
import type { CreatureArt } from './art';
import { MonsterFx, type MoveFx } from './fx';
import { MAX_LEVEL, type OwnedMonster, type SpeciesDef } from './data';
import { type BattleKind, type MonAction, type MonBattle, type MonEvent, MonsterRules, type Outcome, type Side } from './rules';

export interface MonsterBagItem { id: string; name: string; count: number; kind: 'catch' | 'heal'; amount?: number; icon?: string }

export interface MonsterHost {
  sound(n: Sfx): void;
  /** The bag's items a monster battle can use (Capture Orbs, Potions). */
  items(): MonsterBagItem[];
  spendItem(id: string): void;
  /** Leaving: fade out (picture and sound), then `done` closes the screen. */
  outro(done: () => void): void;
  /** The battle is over and its screen closed. `caught`: the wild creature caught (nickname and storage come next). */
  finished(outcome: Outcome, caught: OwnedMonster | null): void;
  log?(text: string): void;
  /** Update 168: play a creature's cry; resolves with how long it lasts (seconds). */
  cry?(sp: SpeciesDef): Promise<number>;
}

/**
 * The battle's own steps besides the rules' events: a cry (the battle waits for it to finish), a line shown while
 * what follows goes on (`say`), and an animation (`fx`: starts it, returns how long to wait).
 */
type Step = MonEvent | { t: 'cry'; side: Side } | { t: 'say'; text: string } | { t: 'fx'; run: () => number };

/** Pictures for the start of a battle (Update 169): the foe's trainer and the hero from behind. */
export interface BattlePeople { trainer?: HTMLCanvasElement | null; hero?: HTMLCanvasElement | null }

export class MonsterBattle {
  private b: MonBattle | null = null;
  private queue: Step[] = [];
  private wait = 0;
  private then: (() => void) | null = null;
  private keys: Record<Side, string> = { player: '', foe: '' };
  private canRun = true;
  private closing = false;

  private readonly fx: MonsterFx;
  constructor(private readonly screen: BattleScreen, private readonly rules: MonsterRules, private readonly art: CreatureArt, private readonly host: MonsterHost) {
    this.fx = new MonsterFx(screen);
  }

  get active(): boolean { return !!this.b; }

  start(kind: BattleKind, team: OwnedMonster[], foes: OwnedMonster[], opts: { trainer?: string; canRun?: boolean; people?: BattlePeople } = {}): void {
    const b = this.b = this.rules.start(kind, team, foes, opts.trainer);
    this.canRun = opts.canRun !== false && kind === 'wild';
    this.queue = []; this.wait = 0; this.then = null; this.closing = false;
    this.screen.setLayout('pocket');
    document.body.classList.add('monster-battle');
    this.screen.setBlocks(false);
    const me = this.rules.active(b, 'player'), foe = this.rules.active(b, 'foe');
    this.keys = { player: `p:${me.uid}`, foe: `f:${foe.uid}` };
    this.screen.open([this.view(foe, 'foe'), this.view(me, 'player')]);
    this.refresh('player', undefined, true); this.refresh('foe');
    this.spheres();
    this.screen.flash();
    // Update 169: the trainer stands where their creature will be and the hero (from behind) where ours will; each
    // slides off and a ball flies in from that side: the foe's from the right, ours from the left.
    this.fx.clear();
    const pk = this.keys.player, fk = this.keys.foe, people = opts.people ?? {};
    this.fx.hide(pk);
    let hero: HTMLElement | null = null, trainer: HTMLElement | null = null;
    const lines: Step[] = [];
    if (kind === 'wild') lines.push({ t: 'cry', side: 'foe' }, { t: 'text', text: `A wild ${this.rules.name(foe)} appeared!` });
    else {
      this.fx.hide(fk);
      lines.push({ t: 'text', text: `${opts.trainer} wants to battle!` }, { t: 'fx', run: () => this.fx.slideOff(trainer, 1) },
        { t: 'say', text: `${opts.trainer} sent out ${this.rules.name(foe)}!` }, { t: 'fx', run: () => this.fx.ballIn('right', fk) }, { t: 'cry', side: 'foe' });
    }
    lines.push({ t: 'fx', run: () => this.fx.slideOff(hero, -1) }, { t: 'say', text: `Go! ${this.rules.name(me)}!` }, { t: 'fx', run: () => this.fx.ballIn('left', pk) }, { t: 'cry', side: 'player' });
    // Placed once the screen has its size.
    requestAnimationFrame(() => {
      if (this.b !== b) return;
      if (people.hero) hero = this.fx.figure(pk, people.hero, 0.5);
      if (kind !== 'wild' && people.trainer) trainer = this.fx.figure(fk, people.trainer, 0.32);
    });
    this.play(lines, () => this.command());
  }

  update(dt: number): void {
    if (!this.b) return;
    this.screen.update(dt);
    if (this.wait > 0) this.wait -= dt;
    if (this.screen.narrating || this.wait > 0) return;
    if (this.queue.length) { this.step(this.queue.shift()!); return; }
    if (this.then) { const t = this.then; this.then = null; t(); }
  }

  /** Stop at once (quitting to the title). */
  abort(): void { if (!this.b) return; this.b = null; this.queue = []; this.then = null; this.fx.clear(); this.screen.close(); document.body.classList.remove('monster-battle'); }

  /* ------------------------------------------------------------------ drawing */

  private view(m: OwnedMonster, side: Side): FighterView {
    const sp = this.rules.sp(m);
    const xp = this.xpOf(m);
    return {
      key: side === 'player' ? `p:${m.uid}` : `f:${m.uid}`, side: side === 'player' ? 'party' : 'enemy', name: this.rules.name(m), level: m.level,
      picture: this.art.picture(sp, 'front'), back: side === 'player' ? this.art.picture(sp, 'back') : undefined,
      icon: this.art.picture(sp, 'front').toDataURL(), scale: 1.6,
      ...(side === 'player' ? { xp } : {}),
    };
  }

  private xpOf(m: OwnedMonster): { have: number; next: number } {
    if (m.level >= MAX_LEVEL) return { have: 1, next: 1 };
    const lo = MonsterRules.expFor(m.level), hi = MonsterRules.expFor(m.level + 1);
    return { have: Math.max(0, m.exp - lo), next: Math.max(1, hi - lo) };
  }

  /** HP (and, with `xp`, the Exp bar: only when one comes out, never mid-turn, so Exp fills after the foe faints). */
  private refresh(side: Side, hp?: number, xp = false): void {
    const m = this.rules.active(this.b!, side);
    const max = this.rules.stats(m).hp;
    this.screen.setVitals(this.keys[side], { hp: hp ?? m.hp, maxHp: max, mp: 0, maxMp: 0 });
    if (side === 'player' && xp) { const x = this.xpOf(m); this.screen.setXp(this.keys.player, x.have / x.next, m.level); }
  }

  /** The balls on each side's block: who can still fight. */
  private spheres(): void {
    const b = this.b!;
    this.screen.setSpheres('party', b.sides.player.party.slice(0, 4).map((m) => (m.hp > 0 ? 'up' : 'ko')));
    if (b.kind === 'trainer') this.screen.setSpheres('enemy', b.sides.foe.party.slice(0, 4).map((m) => (m.hp > 0 ? 'up' : 'ko')));
    else this.screen.setSpheres('enemy', []);
  }

  /* ------------------------------------------------------------------ events */

  private play(ev: Step[], then: () => void): void { this.queue.push(...ev); this.then = then; }

  /** The creature out on `side` cries; nothing moves on until the sound has played out. */
  private cry(side: Side): void {
    if (!this.host.cry) return;
    const sp = this.rules.sp(this.rules.active(this.b!, side)), t0 = performance.now(), b = this.b;
    this.wait = 3;
    void this.host.cry(sp).then((d) => { if (this.b === b) this.wait = Math.max(0, d + 0.15 - (performance.now() - t0) / 1000); }, () => { if (this.b === b) this.wait = 0; });
  }

  private step(e: Step): void {
    const b = this.b!;
    switch (e.t) {
      case 'cry': this.cry(e.side); break;
      case 'say': this.screen.narrate(e.text, false); this.host.log?.(e.text); break;
      case 'fx': this.wait = e.run(); break;
      case 'text':
        if (e.anim) {
          const k = this.keys[e.anim.side], other = this.keys[e.anim.side === 'player' ? 'foe' : 'player'];
          this.screen.narrate(e.text, false);
          this.wait = e.text.length / 40 + 0.5;
          const fx = this.moveFx(e.anim.move, e.anim.category);
          if (fx === 'contact') this.screen.after(this.wait - 0.25, () => this.screen.animate(k, 'lunge', undefined, other));
          else if (fx === 'glow' || fx === 'none') { if (fx === 'glow') this.screen.after(this.wait - 0.25, () => this.screen.animate(k, 'cast')); }
          else {
            // Update 169: drawn from one to the other; the hit lands when it arrives.
            const color = this.rules.data.types.find((t) => t.id === e.anim!.type)?.color ?? '#ffffff';
            this.wait -= 0.25;
            this.queue.unshift({ t: 'fx', run: () => { this.screen.animate(k, 'cast', color); return this.fx.move(fx, k, other, color) + 0.05; } });
          }
        } else this.screen.narrate(e.text, true);
        this.host.log?.(e.text);
        break;
      case 'hit':
        this.screen.animate(this.keys[e.side], 'hit');
        this.screen.popup(this.keys[e.side], String(e.dmg), e.crit ? 'crit' : 'dmg');
        this.host.sound(e.eff > 1 ? 'crit' : 'hit');
        if (e.crit || e.eff > 1) this.screen.shake();
        break;
      case 'hp':
        this.refresh(e.side, e.hp);
        if (e.level) this.screen.setXp(this.keys.player, this.xpOf(this.rules.active(b, 'player')).have / this.xpOf(this.rules.active(b, 'player')).next, e.level, true);
        this.screen.pauseText(0.7);
        break;
      case 'stat':
        this.host.sound(e.up ? 'skill' : 'weak');
        this.screen.animate(this.keys[e.side], e.up ? 'heal' : 'hit');
        this.wait = 0.4;
        break;
      case 'faint':
        this.screen.animate(this.keys[e.side], 'faint');
        this.host.sound('defeat');
        this.spheres();
        this.wait = 0.6;
        break;
      case 'send': {
        // Update 169: one still standing is called back first (a red light); the next comes out of a ball thrown
        // in from its side as its "Go!" line shows.
        const old = this.keys[e.side], uid = old.slice(2);
        const was = b.sides[e.side].party.find((x) => x.uid === uid);
        const swap = (): number => {
          const m = this.rules.active(b, e.side), key = e.side === 'player' ? `p:${m.uid}` : `f:${m.uid}`;
          this.screen.replaceFighter(this.keys[e.side], this.view(m, e.side));
          this.keys[e.side] = key;
          this.refresh(e.side, undefined, true);
          this.spheres();
          this.fx.hide(key);
          const out: Step[] = [{ t: 'fx', run: () => { this.host.sound('menuOk'); return this.fx.ballIn(e.side === 'player' ? 'left' : 'right', key); } }, { t: 'cry', side: e.side }];
          const i = this.queue.findIndex((q) => q.t === 'text');
          if (i >= 0) { const line = this.queue[i] as { text: string }; this.queue.splice(i, 1, { t: 'say', text: line.text }, ...out); }
          else this.queue.unshift(...out);
          return 0.1;
        };
        if (was && was.hp > 0 && old !== `${e.side === 'player' ? 'p' : 'f'}:${this.rules.active(b, e.side).uid}`) {
          this.wait = this.fx.recall(old);
          this.queue.unshift({ t: 'fx', run: swap });
        } else this.wait = swap();
        break;
      }
      case 'exp': {
        const m = b.sides.player.party.find((x) => x.uid === e.uid);
        if (m && m === this.rules.active(b, 'player')) { const x = this.xpOf(m); this.screen.setXp(this.keys.player, x.have / x.next, m.level, e.levels > 0); }
        if (e.levels > 0) this.host.sound('levelUp');
        break;
      }
      case 'learn': this.learn(e.uid, e.move); break;
      case 'catch': this.throwOrb(e.shakes, e.success); break;
      case 'needSwitch': this.teamMenu(true); break;
      case 'end': this.finish(e.outcome); break;
    }
  }

  /**
   * Update 169: the ball is thrown, the creature drawn inside, the ball falls and wobbles up to three times, then
   * holds (sparkles) or breaks open (the creature is back).
   */
  private throwOrb(shakes: number, success: boolean): void {
    const foe = this.keys.foe;
    this.host.sound('menuOk');
    this.wait = this.fx.catchStart(foe);
    const steps: Step[] = Array.from({ length: shakes }, (): Step => ({ t: 'fx', run: () => { this.host.sound('menuMove'); return this.fx.wobble(); } }));
    steps.push({ t: 'fx', run: () => { this.host.sound(success ? 'levelUp' : 'menuBack'); return this.fx.catchEnd(success, foe); } });
    this.queue.unshift(...steps);
  }

  /** How a move looks: its own choice, or by its kind (physical: lunge, special: an orb, status: a glow). */
  private moveFx(id: string | undefined, category: string): MoveFx {
    const fx = (id ? this.rules.move(id)?.fx : undefined) ?? 'auto';
    if (fx !== 'auto') return fx;
    return category === 'physical' ? 'contact' : category === 'special' ? 'orb' : 'glow';
  }

  /** A move to learn with four already known: pick one to forget, or don't learn it. */
  private learn(uid: string, moveId: string): void {
    const b = this.b!, m = b.sides.player.party.find((x) => x.uid === uid);
    const mv = this.rules.move(moveId);
    if (!m || !mv) return;
    const resume = this.then;
    this.then = null;
    const name = this.rules.name(m);
    this.screen.narrate(`${name} wants to learn ${mv.name}, but it already knows four moves. Forget one?`, true);
    const ask = () => {
      if (this.screen.narrating) { this.then = ask; return; }
      const items: ChoiceItem[] = [...m.moves.map((x) => ({ label: this.rules.move(x.id)?.name ?? x.id, right: `PP ${x.pp}` })), { label: `Don’t learn ${mv.name}` }];
      this.screen.choose(`Forget which move?`, items, (i) => {
        const line = i < m.moves.length ? this.rules.learnMove(m, moveId, i) : `${name} did not learn ${mv.name}.`;
        this.queue.unshift({ t: 'text', text: line });
        this.then = resume;
      });
    };
    this.then = ask;
  }

  /* ------------------------------------------------------------------ the player's choices */

  private command(): void {
    const b = this.b!;
    if (b.over) return;
    const me = this.rules.active(b, 'player');
    const items = this.host.items();
    const others = b.sides.player.party.filter((m) => m !== me && m.hp > 0);
    this.screen.message(`What will ${this.rules.name(me)} do?`, true);
    const cmds: (ChoiceItem & { run: () => void })[] = [
      { label: 'Fight', icon: 'attack', detail: 'Use a move', run: () => this.fightMenu() },
      { label: 'Bag', icon: 'items', disabled: !items.length, detail: items.length ? 'Use an item' : 'Nothing to use', run: () => this.bagMenu() },
      { label: 'Team', icon: 'swap', disabled: !others.length, detail: others.length ? 'Switch to another creature' : 'No one else can fight', run: () => this.teamMenu(false) },
      { label: 'Run', icon: 'escape', disabled: !this.canRun, detail: this.canRun ? 'Try to get away' : 'No running from a trainer battle', run: () => this.act({ type: 'run' }) },
    ];
    this.screen.choose(this.rules.name(me), cmds, (i) => { this.screen.message(''); cmds[i].run(); }, undefined, undefined, 0, true);
  }

  private fightMenu(): void {
    const me = this.rules.active(this.b!, 'player');
    const list = me.moves.map((x) => ({ x, mv: this.rules.move(x.id) }));
    const items: ChoiceItem[] = list.map(({ x, mv }) => ({ label: mv?.name ?? x.id, right: `PP ${x.pp}/${mv?.pp ?? x.pp}`,
      detail: mv ? `${this.typeName(mv.type)} · ${mv.category === 'status' ? 'Status' : `${mv.category === 'physical' ? 'Physical' : 'Special'} · Power ${mv.power}`}${mv.accuracy ? ` · Acc ${mv.accuracy}` : ''}` : '', disabled: x.pp <= 0 && list.some((o) => o.x.pp > 0) }));
    this.screen.choose('Moves', items, (i) => this.act({ type: 'move', index: i }), () => this.command());
  }

  private typeName(id: string): string { return this.rules.data.types.find((t) => t.id === id)?.name ?? id; }

  private bagMenu(): void {
    const items = this.host.items();
    this.screen.choose('Bag', items.map((it) => ({ label: it.name, right: `×${it.count}`, iconUrl: it.icon, inlineIcon: !!it.icon, disabled: it.kind === 'catch' && this.b!.kind !== 'wild',
      detail: it.kind === 'catch' ? (this.b!.kind === 'wild' ? 'Throw it to catch the wild creature' : 'Can’t catch a trainer’s creature') : `Heals ${it.amount ?? 20} HP` })),
    (i) => {
      const it = items[i];
      if (it.kind === 'catch') { this.host.spendItem(it.id); this.act({ type: 'item', item: it.name, kind: 'catch' }); return; }
      const team = this.b!.sides.player.party;
      this.screen.choose(`Use ${it.name} on`, team.map((m) => ({ label: this.rules.name(m), right: `${m.hp}/${this.rules.stats(m).hp}`, disabled: m.hp <= 0 || m.hp >= this.rules.stats(m).hp })),
        (k) => { this.host.spendItem(it.id); this.act({ type: 'item', item: it.name, kind: 'heal', amount: it.amount, target: k }); }, () => this.bagMenu());
    }, () => this.command());
  }

  /** Team: switch (a turn), or after a faint, who comes out next (no going back). */
  private teamMenu(forced: boolean): void {
    const b = this.b!, team = b.sides.player.party, cur = b.sides.player.active;
    const resume = this.then;
    if (forced) this.then = null;
    this.screen.choose(forced ? 'Who’s next?' : 'Team', team.map((m, i) => ({ label: this.rules.name(m), iconUrl: this.art.picture(this.rules.sp(m)).toDataURL(), inlineIcon: true,
      right: `Lv ${m.level} · ${m.hp}/${this.rules.stats(m).hp}`, disabled: m.hp <= 0 || i === cur })),
    (i) => {
      if (forced) { this.queue.unshift(...this.rules.forcedSwitch(b, i)); this.then = resume; }
      else this.act({ type: 'switch', index: i });
    }, forced ? undefined : () => this.command());
  }

  private act(a: MonAction): void {
    this.screen.idle();
    this.play(this.rules.turn(this.b!, a), () => this.command());
  }

  /* ------------------------------------------------------------------ the end */

  private finish(outcome: Outcome): void {
    if (this.closing) return;
    this.closing = true;
    const b = this.b!;
    const caught = outcome === 'caught' ? this.rules.active(b, 'foe') : null;
    this.queue = [];
    this.then = null;
    const close = () => {
      this.host.outro(() => {
        this.b = null;
        this.fx.clear();
        this.screen.close();
        document.body.classList.remove('monster-battle');
        // A tapped battle button keeps focus otherwise, and the keyboard would stop moving the hero.
        (document.activeElement as HTMLElement | null)?.blur?.();
        this.host.finished(outcome, caught);
      });
    };
    if (outcome === 'win') { this.host.sound('victory'); }
    // Wait for the last lines to be read.
    const go = () => { if (this.screen.narrating) { this.then = go; return; } close(); };
    this.then = go;
  }
}
