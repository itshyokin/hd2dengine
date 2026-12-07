/**
 * Monster collecting (Update 166): an engine add-on, on with Database → System → Monster collecting. Its data:
 * creatures (species), their moves, types with a chart, encounter tables per map, starters and the items it uses.
 * A project with it off (the default) plays as it always has.
 */

/** The six stats, Pokémon-style. */
export const MON_STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'] as const;
export type MonStat = (typeof MON_STATS)[number];
export const MON_STAT_NAMES: Record<MonStat, string> = { hp: 'HP', atk: 'Attack', def: 'Defense', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed' };
export type MonStats = Record<MonStat, number>;

export interface MonTypeDef { id: string; name: string; color: string }

/**
 * A picture of a creature: a whole image (a PNG of its own), or a region of a sheet (x, y, w, h in the image's
 * pixels). No picture: a placeholder drawn from its types' colours.
 */
export interface MonSprite { image: string; x?: number; y?: number; w?: number; h?: number }

export interface SpeciesDef {
  id: string;
  name: string;
  types: string[];
  base: MonStats;
  /** 3 (hard) to 255 (easy). */
  catchRate: number;
  /** Base EXP it gives when beaten. */
  baseExp: number;
  /** [level, move id], in level order. */
  learnset: [number, string][];
  front?: MonSprite;
  back?: MonSprite;
  /** Update 168: its cry (a sound file), heard when it comes out; none: a made-up cry of its own. */
  cry?: string;
}

export type MoveCategory = 'physical' | 'special' | 'status';

export interface MoveDef {
  id: string;
  name: string;
  type: string;
  category: MoveCategory;
  /** 0 for status moves. */
  power: number;
  /** 1–100 (0: never misses). */
  accuracy: number;
  pp: number;
  priority?: number;
  /** Status moves: raise or lower a stat by stages. */
  effect?: { target: 'self' | 'foe'; stat: Exclude<MonStat, 'hp'>; stages: number };
  /** Update 169: how it looks in battle (unset: automatic). */
  fx?: import('./fx').MoveFx;
}

/** A wild creature on a map's table: species, levels and how often (weight). */
export interface EncounterRow { species: string; min: number; max: number; weight: number }

export interface MonsterData {
  /** Database → System → Monster collecting. */
  enabled?: boolean;
  types: MonTypeDef[];
  /** attacker type → defender type → multiplier (0, 0.5, 2). Pairs not listed: ×1. */
  chart: Record<string, Record<string, number>>;
  species: SpeciesDef[];
  moves: MoveDef[];
  /** Wild creatures per map name (tall grass), and the chance a step in tall grass starts a battle (%, default 12). */
  encounters: Record<string, EncounterRow[]>;
  encounterRate?: number;
  /** The creatures a new game offers (species ids), and the level they start at (default 5). */
  starters: string[];
  starterLevel?: number;
  /** The intro line after choosing ({name}: the player's name). */
  intro?: string;
  /** Items (Database → Items) that catch creatures, and what the Care Center tops the bag up to. */
  captureItems?: string[];
  careTopUp?: { item: string; count: number }[];
  /** Update 169: the hero seen from behind at the start of a battle (unset: the hero's character, facing away). */
  playerBack?: MonSprite;
}

export const MAX_TEAM = 6;
export const MAX_LEVEL = 100;
export const MAX_MOVES = 4;

/** A creature the player owns (or a wild or trainer's one in a battle). */
export interface OwnedMonster {
  uid: string;
  species: string;
  nickname?: string;
  level: number;
  exp: number;
  ivs: MonStats;
  hp: number;
  moves: { id: string; pp: number }[];
  /** For later care activities and minigames. */
  care: { hunger: number; thirst: number; happiness: number; groomed: number };
}

/** What the save keeps: the team (order matters: the first that can fight leads) and the storage box. */
export interface CollectionData {
  team: OwnedMonster[];
  storage: OwnedMonster[];
  /** The last Care Center used (map and spot), where a lost battle sends the player. */
  care?: { map: string; x: number; z: number; dir?: import('../../world/types').Dir };
  /** Species seen and caught (the dex). */
  seen?: string[];
  caught?: string[];
}

export function emptyMonsterData(): MonsterData {
  return { types: [], chart: {}, species: [], moves: [], encounters: {}, starters: [] };
}

/** The Database's monster data with every list present. */
export function monsterData(m: Partial<MonsterData> | undefined): MonsterData {
  return {
    ...emptyMonsterData(), ...(m ?? {}),
    types: Array.isArray(m?.types) ? m!.types : [],
    chart: m?.chart && typeof m.chart === 'object' ? m.chart : {},
    species: Array.isArray(m?.species) ? m!.species : [],
    moves: Array.isArray(m?.moves) ? m!.moves : [],
    encounters: m?.encounters && typeof m.encounters === 'object' ? m.encounters : {},
    starters: Array.isArray(m?.starters) ? m!.starters : [],
  };
}

export const monstersOn = (db: { monsters?: Partial<MonsterData> }): boolean => !!db.monsters?.enabled;
