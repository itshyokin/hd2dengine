/**
 * Projects (Update 165): one engine, several games. Each game keeps its data and imported files in its own folder,
 * public/projects/<id>/data/… and public/projects/<id>/assets/…, listed in public/projects/projects.json.
 *
 * Paths stored in a project's files stay as they always were ("data/maps/x.json", "assets/props/lamp.png"); they are
 * turned into the project's folder only when a file is read or written (`projectPath`). The engine's own built-in
 * libraries (LPC weapons, built-in clothing, the LPC tile library) stay shared in public/assets/.
 *
 * Which project: ?project=<id> in the address; else (in the editor) the one opened last; else the list's default.
 */

export interface ProjectEntry { id: string; name: string }
export interface ProjectList { default: string; projects: ProjectEntry[] }

/** The first project: the game that was here before projects existed. */
export const FIRST_PROJECT = 'titamas';
/** public/projects/projects.json, relative to public/. */
export const PROJECT_LIST_PATH = 'projects/projects.json';
const LAST_KEY = 'saturn.project';

/** Engine files shared by every project (relative to public/). */
const SHARED = /^assets\/(?:lpc-library\/|worn\/builtin\/|weapons\/(?!custom\/))/;

export const validProjectId = (id: string): boolean => /^[a-z0-9][a-z0-9_-]{0,47}$/.test(id);

/** A folder-safe id from a name ("Pocket Pals" → "pocketpals"). */
export function projectIdFrom(name: string, taken: string[] = []): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 40) || 'game';
  let id = base, n = 2;
  while (taken.includes(id)) id = `${base}${n++}`;
  return id;
}

let current = '';

/** The project being played or edited. */
export const currentProject = (): string => current || FIRST_PROJECT;
export function setCurrentProject(id: string): void { current = id; }

/** Where a project's file is, relative to public/: "data/database.json" → "projects/<id>/data/database.json". */
export function projectPath(path: string, id = currentProject()): string {
  if (!/^(?:data|assets)\//.test(path) || SHARED.test(path)) return path;
  return `projects/${id}/${path}`;
}

/** The other way round: a path inside a project's folder back to the project's own path (null: not in it). */
export function withinProject(path: string, id = currentProject()): string | null {
  const pre = `projects/${id}/`;
  return path.startsWith(pre) ? path.slice(pre.length) : null;
}

export function normalizeProjectList(v: unknown): ProjectList {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<ProjectList>;
  const projects = (Array.isArray(o.projects) ? o.projects : [])
    .filter((p): p is ProjectEntry => !!p && typeof p.id === 'string' && validProjectId(p.id))
    .map((p) => ({ id: p.id, name: typeof p.name === 'string' && p.name.trim() ? p.name : p.id }));
  if (!projects.length) projects.push({ id: FIRST_PROJECT, name: 'Titamas' });
  const def = typeof o.default === 'string' && projects.some((p) => p.id === o.default) ? o.default : projects[0].id;
  return { default: def, projects };
}

export const formatProjectList = (l: ProjectList): string => JSON.stringify(l, null, 2) + '\n';

/** The hosted list of projects (public/projects/projects.json). */
export async function fetchProjectList(): Promise<ProjectList> {
  try {
    const r = await fetch(PROJECT_LIST_PATH, { cache: 'no-store' });
    return normalizeProjectList(r.ok ? await r.json() : null);
  } catch { return normalizeProjectList(null); }
}

/** The project named in the address (?project=<id>), if any. */
export function projectFromUrl(): string | null {
  const q = new URLSearchParams(location.search).get('project');
  return q && validProjectId(q) ? q : null;
}

/** The project the editor opened last on this device. */
export function lastProject(): string | null {
  try { const v = localStorage.getItem(LAST_KEY); return v && validProjectId(v) ? v : null; } catch { return null; }
}
export function rememberProject(id: string): void {
  try { localStorage.setItem(LAST_KEY, id); } catch { /* private window: not remembered */ }
}

/**
 * Pick the project for the game: ?project=<id>, else the list's default. (A playtest always names its project.)
 */
export async function chooseGameProject(): Promise<string> {
  const id = projectFromUrl() ?? (location.protocol === 'file:' ? FIRST_PROJECT : (await fetchProjectList()).default);
  setCurrentProject(id);
  return id;
}
