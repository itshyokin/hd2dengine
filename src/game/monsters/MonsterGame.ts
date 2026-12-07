/**
 * Monster collecting in the game (Update 166): the player's team and storage (kept in the save), wild creatures in
 * tall grass, trainers (who challenge the player on sight), the Care Center, catching and naming, and the Team
 * menu. Only runs when Database → System → Monster collecting is on.
 */
import type { Sfx } from '../../audio/sfx';
import type { BattleScreen } from '../../ui/BattleScreen';
import type { MenuItem } from '../../ui/GameMenu';
import type { TabGroup } from '../../ui/tabs';
import type { Command, Database, Dir, ItemDef } from '../../world/types';
import { CreatureArt } from './art';
import { type CollectionData, MAX_TEAM, MON_STATS, MON_STAT_NAMES, type MonsterData, monsterData, type OwnedMonster } from './data';
import { type MonsterBagItem, MonsterBattle } from './MonsterBattle';
import { MonsterRules, type Outcome } from './rules';

export type MonsterCommand = Extract<Command, { cmd: 'monster' }>;

/** What the game lends the add-on. */
export interface MonsterGameHost {
  db(): Database;
  resolve(path: string): string;
  screen: BattleScreen;
  sound(s: Sfx): void;
  /** Update 168: a creature's cry (its file, or a made-up one from `seed`); resolves with its length in seconds. */
  cry(src: string | undefined, seed: string): Promise<number>;
  /** Update 169: the hero's character seen from behind, and the running event's character facing us (battle intros). */
  heroFigure(): HTMLCanvasElement | null;
  eventFigure(): HTMLCanvasElement | null;
  items: { get(id: string): ItemDef | undefined; values(): Iterable<ItemDef> };
  inventory: { count(id: string): number; add(id: string, n: number): number; remove(id: string, n: number): unknown };
  itemIcon(id: string): string | undefined;
  /** The way into a battle (the sting and the picture breaking up), then `start`. */
  intro(start: () => void): void;
  /** The way out: picture and sound fade, then `done` (the field comes back). */
  outro(done: () => void): void;
  /** A battle ended: the short grace before the next one. */
  afterBattle(): void;
  switchOn(id: string): boolean;
  setSwitch(id: string, on: boolean): void;
  setVar(id: string, v: number): void;
  /** Where the player is now (map name and tile spot). */
  where(): { map: string; x: number; z: number; dir: Dir };
  /** Send the player somewhere (a lost battle: the last Care Center). */
  sendTo(map: string, x: number, z: number, dir?: Dir): void;
  /** Stop whatever event is running (a lost battle). */
  stopEvent(): void;
  notice(text: string): void;
  log(text: string): void;
  playerName(): string;
  /** The pause menu's menu (the Team screen uses it). */
  menu: { push(title: string, items: MenuItem[], opts?: { tabs?: TabGroup; onBack?: () => void; note?: string; subtitle?: string }): void; back(): void; refresh(items: MenuItem[], note?: string): void };
}

const uid = () => Math.random().toString(36).slice(2, 10);

export class MonsterGame {
  data: MonsterData = monsterData(undefined);
  rules = new MonsterRules(this.data);
  art = new CreatureArt([], (p) => p);
  col: CollectionData = { team: [], storage: [] };
  private battle: MonsterBattle;
  private naming: HTMLElement | null = null;
  private lastTile = -1;
  /** A trainer battle waiting on its result (the event's switch and variable). */
  private pendingTrainer: MonsterCommand | null = null;

  constructor(private readonly host: MonsterGameHost) {
    this.battle = this.makeBattle();
  }

  get on(): boolean { return !!this.host.db().monsters?.enabled; }
  /** A battle on screen, or the nickname box open: the field waits. */
  get active(): boolean { return this.battle.active || !!this.naming; }

  /** A (new) Database: the add-on's data, and the creatures' pictures. */
  async load(): Promise<void> {
    this.data = monsterData(this.host.db().monsters);
    this.rules = new MonsterRules(this.data);
    this.art = new CreatureArt(this.data.types, this.host.resolve);
    this.battle = this.makeBattle();
    document.body.classList.toggle('monsters-on', this.on);
    if (this.on) { await this.art.preload(this.data.species); this.heroBack = await this.art.sprite(this.data.playerBack); }
  }
  /** The hero from behind (Database → Monster setup → Hero from behind), loaded with the creatures. */
  private heroBack: HTMLCanvasElement | null = null;
  private hero(): HTMLCanvasElement | null { return this.heroBack ?? this.host.heroFigure(); }

  private makeBattle(): MonsterBattle {
    return new MonsterBattle(this.host.screen, this.rules, this.art, {
      sound: (s) => this.host.sound(s),
      cry: (sp) => this.host.cry(sp.cry, sp.id),
      items: () => this.bagItems(),
      spendItem: (id) => { this.host.inventory.remove(id, 1); },
      outro: (done) => this.host.outro(done),
      finished: (o, caught) => this.finished(o, caught),
      log: (t) => this.host.log(t),
    });
  }

  update(dt: number): void { this.battle.update(dt); }
  abort(): void { this.battle.abort(); this.naming?.remove(); this.naming = null; this.pendingTrainer = null; }

  /* ------------------------------------------------------------------ the save */

  fresh(): void { this.col = { team: [], storage: [] }; this.lastTile = -1; }
  toJSON(): CollectionData | undefined { return this.col.team.length || this.col.storage.length || this.col.care ? JSON.parse(JSON.stringify(this.col)) as CollectionData : undefined; }
  loadSave(d: CollectionData | undefined): void {
    this.col = { team: Array.isArray(d?.team) ? d!.team : [], storage: Array.isArray(d?.storage) ? d!.storage : [], care: d?.care, seen: d?.seen ?? [], caught: d?.caught ?? [] };
    this.lastTile = -1;
  }

  private mark(list: 'seen' | 'caught', species: string): void {
    const l = (this.col[list] ??= []);
    if (!l.includes(species)) l.push(species);
  }

  /* ------------------------------------------------------------------ the bag in battle */

  private bagItems(): MonsterBagItem[] {
    const out: MonsterBagItem[] = [];
    const catchers = new Set(this.data.captureItems ?? []);
    for (const d of this.host.items.values()) {
      const n = this.host.inventory.count(d.id);
      if (n <= 0) continue;
      if (catchers.has(d.id)) out.push({ id: d.id, name: d.name, count: n, kind: 'catch', icon: this.host.itemIcon(d.id) });
      else if (d.kind === 'consumable' && (d.restore?.hp ?? 0) > 0) out.push({ id: d.id, name: d.name, count: n, kind: 'heal', amount: d.restore!.hp, icon: this.host.itemIcon(d.id) });
    }
    return out;
  }

  /* ------------------------------------------------------------------ battles */

  private canFight(): boolean { return this.col.team.some((m) => m.hp > 0); }

  /** A step onto another tile: in tall grass, now and then a wild creature. */
  step(tile: number, grass: boolean, map: string): boolean {
    if (!this.on || tile === this.lastTile) return false;
    this.lastTile = tile;
    if (!grass || !this.canFight()) return false;
    const rows = this.data.encounters[map];
    if (!rows?.length) return false;
    if (Math.random() * 100 >= (this.data.encounterRate ?? 12)) return false;
    const foe = this.rules.wild(rows);
    if (!foe) return false;
    foe.uid = `w${uid()}`;
    this.mark('seen', foe.species);
    this.host.intro(() => this.battle.start('wild', this.col.team, [foe], { people: { hero: this.hero() } }));
    return true;
  }

  private trainerBattle(c: MonsterCommand): void {
    const foes = (c.team ?? []).filter((t) => this.rules.species.has(t.species)).map((t) => ({ ...this.rules.create(t.species, Math.max(1, t.level || 5)), uid: `t${uid()}` }));
    if (!foes.length) { this.host.notice('This trainer has no creatures (Monster → Team)'); return; }
    if (!this.canFight()) { this.host.notice('None of your creatures can fight'); return; }
    for (const f of foes) this.mark('seen', f.species);
    this.pendingTrainer = c;
    const name = c.trainer || 'Trainer';
    // Their picture (the command's, else their event's character) is ready before the screen fades.
    const fallback = this.host.eventFigure();
    void this.art.sprite(c.picture).then((pic) => {
      const people = { hero: this.hero(), trainer: pic ?? fallback };
      this.host.intro(() => this.battle.start('trainer', this.col.team, foes, { trainer: name, people }));
    });
  }

  private finished(outcome: Outcome, caught: OwnedMonster | null): void {
    this.host.afterBattle();
    const t = this.pendingTrainer;
    this.pendingTrainer = null;
    if (t) {
      if (outcome === 'win' && t.beaten) this.host.setSwitch(t.beaten, true);
      if (t.resultVar) this.host.setVar(t.resultVar, outcome === 'win' ? 1 : 0);
    }
    if (outcome === 'lose') { this.blackOut(); return; }
    if (caught) {
      caught.uid = uid();
      this.mark('caught', caught.species);
      // Its stat changes and its moves' PP as they were; everything else stays (its health too).
      this.askName(caught, () => {
        const where = this.rules.keep(this.col.team, this.col.storage, caught);
        const name = this.rules.name(caught);
        this.host.notice(where === 'team' ? `${name} joined your team!` : `Your team is full: ${name} was sent to storage.`);
        this.host.log(`Caught ${name}`);
      });
    }
  }

  /** All fainted: back to the last Care Center (or where the game started), everyone healed. */
  private blackOut(): void {
    this.host.stopEvent();
    for (const m of [...this.col.team, ...this.col.storage]) this.rules.heal(m);
    const c = this.col.care, db = this.host.db();
    this.host.notice('You hurried back to the Care Center…');
    if (c) this.host.sendTo(c.map, c.x, c.z, c.dir);
    else this.host.sendTo(db.startMap, db.start.x, db.start.z, db.start.dir);
  }

  /* ------------------------------------------------------------------ naming */

  private askName(m: OwnedMonster, then: () => void): void {
    const sp = this.rules.sp(m);
    const box = document.createElement('div');
    box.className = 'monster-name';
    box.innerHTML = `<div class="monster-name-box" role="dialog" aria-label="Nickname"><p>Give a nickname to the caught ${sp.name}?</p><input type="text" maxlength="12" placeholder="${sp.name}" aria-label="Nickname"><div class="monster-name-actions"><button type="button" data-k="no">No</button><button type="button" data-k="ok">OK</button></div></div>`;
    const input = box.querySelector('input')!;
    const done = (keep: boolean) => {
      if (!this.naming) return;
      const v = input.value.trim();
      if (keep && v && v !== sp.name) m.nickname = v;
      box.remove(); this.naming = null;
      this.host.sound('menuOk');
      then();
    };
    box.addEventListener('click', (e) => { const k = (e.target as HTMLElement).closest<HTMLElement>('[data-k]')?.dataset.k; if (k) done(k === 'ok'); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } else if (e.key === 'Escape') { e.preventDefault(); done(false); } e.stopPropagation(); });
    document.body.append(box);
    this.naming = box;
    setTimeout(() => input.focus(), 50);
    // Update 168: a controller too: A keeps the name (or the species' own), B says No. A press must start here.
    const held = new Set<string>();
    const poll = () => {
      if (this.naming !== box) return;
      for (const pad of navigator.getGamepads?.() ?? []) {
        if (!pad) continue;
        for (const [i, keep] of [[0, true], [1, false]] as const) {
          const id = `${pad.index}:${i}`, down = !!pad.buttons[i]?.pressed;
          if (down && !held.has(id) && held.has(`${id}:up`)) { done(keep); return; }
          if (down) held.add(id); else { held.delete(id); held.add(`${id}:up`); }
        }
      }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  }

  /* ------------------------------------------------------------------ trainers see the player */

  /**
   * A trainer (an event whose page has a Monster → Trainer battle with Sight) facing the player within that many
   * tiles, not beaten yet: their event runs (the challenge). Returns the event to run.
   */
  spot<E extends { x: number; z: number; page: { commands: Command[] } | null; character: { dir: Dir } | null; onMap: boolean }>(events: E[], px: number, pz: number): { ev: E; tx: number; tz: number } | null {
    if (!this.on || !this.canFight()) return null;
    const tx = Math.floor(px), tz = Math.floor(pz);
    for (const ev of events) {
      if (!ev.onMap || !ev.page) continue;
      const c = ev.page.commands.find((x): x is MonsterCommand => x.cmd === 'monster' && x.op === 'trainer');
      if (!c || !(c.sight && c.sight > 0) || (c.beaten && this.host.switchOn(c.beaten))) continue;
      const ex = Math.floor(ev.x), ez = Math.floor(ev.z), dir = ev.character?.dir ?? 'down';
      const [dx, dz] = dir === 'up' ? [0, -1] : dir === 'down' ? [0, 1] : dir === 'left' ? [-1, 0] : [1, 0];
      // They walk up to the tile next to the player.
      for (let k = 1; k <= c.sight; k++) if (ex + dx * k === tx && ez + dz * k === tz) return { ev, tx: ex + dx * (k - 1), tz: ez + dz * (k - 1) };
    }
    return null;
  }

  /* ------------------------------------------------------------------ the event command */

  /** Run a Monster command: a line to show, commands to run next (the starter choice), or nothing. */
  command(c: MonsterCommand): string | Command[] | null {
    if (!this.on) return null;
    switch (c.op) {
      case 'care': {
        for (const m of [...this.col.team, ...this.col.storage]) this.rules.heal(m);
        for (const t of this.data.careTopUp ?? []) {
          const have = this.host.inventory.count(t.item);
          if (have < t.count && this.host.items.get(t.item)) this.host.inventory.add(t.item, t.count - have);
        }
        const w = this.host.where();
        this.col.care = { map: w.map, x: w.x, z: w.z, dir: w.dir };
        this.host.sound('save');
        return c.silent ? null : 'Your creatures are fully healed!';
      }
      case 'give': {
        if (!c.species || !this.rules.species.has(c.species)) return null;
        const m = this.rules.create(c.species, Math.max(1, c.level ?? this.data.starterLevel ?? 5));
        if (c.nickname) m.nickname = c.nickname;
        this.mark('seen', m.species); this.mark('caught', m.species);
        const where = this.rules.keep(this.col.team, this.col.storage, m);
        this.host.sound('item');
        return c.silent ? null : where === 'team' ? `${this.rules.name(m)} joined your team!` : `${this.rules.name(m)} was sent to storage.`;
      }
      case 'trainer':
        if (c.beaten && this.host.switchOn(c.beaten)) return null;
        this.trainerBattle(c);
        return null;
      case 'starter': {
        const list = this.data.starters.map((id) => this.rules.species.get(id)).filter((s): s is NonNullable<typeof s> => !!s);
        if (!list.length) return null;
        const lv = this.data.starterLevel ?? 5;
        const intro = (this.data.intro ?? '').replace(/\{name\}/g, this.host.playerName());
        const out: Command[] = [
          { cmd: 'text', text: 'Choose your first partner!' },
          { cmd: 'choice', options: list.map((s) => `${s.name} (${s.types.map((t) => this.data.types.find((x) => x.id === t)?.name ?? t).join(' / ')})`),
            branches: list.map((s) => [{ cmd: 'monster', op: 'give', species: s.id, level: lv } as Command]) },
        ];
        if (intro) out.push({ cmd: 'text', text: intro });
        return out;
      }
    }
    return null;
  }

  /** The new game's starter choice (once, with no creatures yet). */
  wantsStarter(): boolean { return this.on && !this.col.team.length && this.data.starters.length > 0; }

  /* ------------------------------------------------------------------ the Team menu */

  /** The pause menu's Team tab: the team (pick one for its page) and Storage. */
  openTeam(tabs: TabGroup | undefined, done: () => void): void {
    this.host.menu.push('Team', this.teamItems(), { tabs, onBack: done, note: this.teamNote() });
  }
  private teamNote(): string | undefined { return this.col.team.length ? undefined : 'No creatures yet.'; }
  private teamItems(): MenuItem[] {
    const r = this.rules, team = this.col.team;
    const line = (m: OwnedMonster) => `Lv ${m.level} · HP ${m.hp}/${r.stats(m).hp}${m.hp <= 0 ? ' · Fainted' : ''}`;
    const items: MenuItem[] = team.map((m, i) => ({ label: r.name(m), detail: line(m), pick: () => this.monsterPage(m, i) }));
    items.push({ label: `Storage (${this.col.storage.length})`, detail: 'Creatures you’ve caught that aren’t on your team', pick: () => this.storageMenu() });
    return items;
  }
  /** Changed: back to the Team list, shown afresh. */
  private backToTeam(): void { this.host.sound('menuOk'); this.host.menu.back(); this.host.menu.refresh(this.teamItems(), this.teamNote() ?? ''); }

  private monsterPage(m: OwnedMonster, i: number): void {
    const r = this.rules, sp = r.sp(m), st = r.stats(m), team = this.col.team;
    const types = sp.types.map((t) => this.data.types.find((x) => x.id === t)?.name ?? t).join(' / ');
    const next = m.level >= 100 ? '—' : String(MonsterRules.expFor(m.level + 1) - m.exp);
    const info: MenuItem[] = [
      { label: `${sp.name} · ${types}`, detail: `Lv ${m.level} · EXP to next level ${next}`, disabled: true },
      { label: MON_STATS.map((k) => `${MON_STAT_NAMES[k]} ${k === 'hp' ? `${m.hp}/${st.hp}` : st[k]}`).join(' · '), disabled: true },
      ...m.moves.map((x) => { const mv = r.move(x.id); return { label: mv?.name ?? x.id, detail: `PP ${x.pp}/${mv?.pp ?? x.pp}${mv ? ` · ${this.data.types.find((t) => t.id === mv.type)?.name ?? mv.type}` : ''}`, disabled: true }; }),
      { label: 'Lead the team', disabled: i === 0, pick: () => { team.splice(i, 1); team.unshift(m); this.backToTeam(); } },
      { label: 'Send to storage', disabled: team.length <= 1 || !team.some((o) => o !== m && o.hp > 0), pick: () => { team.splice(i, 1); this.col.storage.push(m); this.backToTeam(); } },
    ];
    this.host.menu.push(r.name(m), info);
  }

  private storageMenu(): void {
    const r = this.rules, box = this.col.storage;
    const items: MenuItem[] = box.map((m, i) => ({ label: r.name(m), detail: `Lv ${m.level} · ${r.sp(m).name}`, disabled: this.col.team.length >= MAX_TEAM,
      pick: () => { box.splice(i, 1); this.col.team.push(m); this.backToTeam(); } }));
    this.host.menu.push('Storage', items, { note: box.length ? (this.col.team.length >= MAX_TEAM ? 'Your team is full (six).' : 'Pick one to bring it onto your team.') : 'Storage is empty.' });
  }
}
