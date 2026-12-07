/**
 * Where the editor reads and writes data. Three kinds:
 *  - dev:    running under `npm run dev`; files go through the dev server
 *  - folder: the editor opened as a file (Map Editor.html) with a project folder picked
 *            through the browser's File System Access API (Chrome / Edge)
 *  - browser: the hosted editor (GitHub Pages) on a tablet: changes kept in the browser (see browserProject.ts)
 *  - static: a hosted or preview copy where the browser can't keep files; saving exports JSON
 */
import { loadAssets, loadDatabase, loadMap, normalizeAssets } from '../shared/dataFiles';
import { type ProjectList, formatProjectList, normalizeProjectList, projectPath } from '../shared/projects';
import { migrateMap } from '../world/props';
import type { AssetRegistry, Database, MapData } from '../world/types';

/**
 * Update 165: the games in this engine folder (public/projects/<id>/), and making, copying, renaming and deleting them.
 * `files` for create: the new project's own files (data/database.json, data/maps/map001.json…) and their text.
 */
export interface ProjectOps {
  list(): Promise<ProjectList>;
  create(id: string, name: string, files: Record<string, string>): Promise<void>;
  duplicate(from: string, id: string, name: string, progress?: (text: string) => void): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  /** To .trash/projects/ (dev server, project folder); on a tablet, deleted on GitHub at the next Push. */
  remove(id: string): Promise<void>;
}

export interface Project {
  kind: 'dev' | 'folder' | 'browser' | 'static';
  /** Shown in the toolbar, e.g. the folder name. */
  label: string;
  /** Update 165: the project (game) being edited: its files are in public/projects/<id>/. */
  id: string;
  projects?: ProjectOps;
  canSave: boolean;
  readDatabase(): Promise<Database>;
  readMap(name: string): Promise<MapData>;
  listMaps(): Promise<string[]>;
  /** `file` is relative to the data folder: "database.json" or "maps/<name>.json". */
  write(file: string, text: string): Promise<void>;
  /**
   * Update 162: delete a map's file (Maps window → Delete / Rename). Dev server and project folder keep a copy in the
   * project's .trash/maps/ folder; the browser project notes it so Push to GitHub deletes it there too.
   */
  removeMap?(name: string): Promise<void>;
  readAssets(): Promise<AssetRegistry>;
  /** Can imported images be stored in the project (public/assets/)? */
  canStoreImages: boolean;
  /** `path` is the project's own path, e.g. "assets/props/lamp.png" (in public/projects/<id>/), or "audio/…". */
  readFile(path: string): Promise<Blob>;
  writeFile(path: string, data: Blob): Promise<void>;
  /** The sound files in the project's audio/ folders, as "audio/music/x.wav" paths (used where they are). */
  listAudio?(): Promise<string[]>;
}

/** The built site's list of its audio files (the hosted editor can't look inside folders). */
export async function audioManifest(): Promise<string[]> {
  try { const r = await fetch('data/audio.json', { cache: 'no-store' }); if (!r.ok) return []; const v = (await r.json()) as unknown; return Array.isArray(v) ? (v as string[]) : []; } catch { return []; }
}

async function fetchBlob(path: string): Promise<Blob> {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Couldn't load ${path} (HTTP ${res.status})`);
  return res.blob();
}

/* ------------------------------------------------------------ dev server */

/** POST to the dev / editor server; throws its error message. */
async function post(url: string, body?: BodyInit, json = false): Promise<unknown> {
  const res = await fetch(url, { method: 'POST', body, headers: json ? { 'Content-Type': 'application/json' } : undefined });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/** Making and changing projects through the dev / editor server (tools/projects-api.mjs). */
function serverProjects(): ProjectOps {
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  return {
    list: async () => { const r = await fetch('/__editor/projects', { cache: 'no-store' }); return normalizeProjectList(r.ok ? await r.json() : null); },
    create: async (id, name, files) => { await post(`/__editor/projects?${q({ op: 'new', id, name })}`, JSON.stringify({ files }), true); },
    duplicate: async (from, id, name) => { await post(`/__editor/projects?${q({ op: 'duplicate', from, id, name })}`); },
    rename: async (id, name) => { await post(`/__editor/projects?${q({ op: 'rename', id, name })}`); },
    remove: async (id) => { await post(`/__editor/projects?${q({ op: 'delete', id })}`); },
  };
}

export async function devServerProject(id: string): Promise<Project | null> {
  const pq = `project=${encodeURIComponent(id)}`;
  const list = async (): Promise<string[] | null> => {
    try {
      const res = await fetch(`/__editor/maps?${pq}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const data = (await res.json()) as unknown;
      return Array.isArray(data) ? (data as string[]) : null;
    } catch { return null; }
  };
  if (location.protocol === 'file:' || !(await list())) return null;
  // Tell the small editor server (tools/editor-server.mjs) the editor is still open.
  const ping = () => void fetch('/__editor/ping', { cache: 'no-store' }).catch(() => {});
  ping();
  setInterval(ping, 20000);
  return {
    kind: 'dev', label: 'Project (dev server)', id, projects: serverProjects(), canSave: true, canStoreImages: true,
    readDatabase: loadDatabase, readMap: loadMap, readAssets: loadAssets, readFile: (p) => fetchBlob(projectPath(p, id)),
    writeFile: async (file, data) => {
      const res = await fetch(`/__editor/upload?file=${encodeURIComponent(file)}&${pq}`, { method: 'POST', body: data });
      if (!res.ok) {
        const msg = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(msg.error ?? `HTTP ${res.status}`);
      }
    },
    listMaps: async () => (await list()) ?? [],
    listAudio: async () => {
      try { const r = await fetch('/__editor/audio', { cache: 'no-store' }); if (!r.ok) return []; const v = (await r.json()) as unknown; return Array.isArray(v) ? (v as string[]) : []; } catch { return []; }
    },
    removeMap: async (name) => {
      const res = await fetch(`/__editor/delete?file=${encodeURIComponent(`maps/${name}.json`)}&${pq}`, { method: 'POST' });
      if (!res.ok) {
        const msg = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(msg.error ?? `HTTP ${res.status}`);
      }
    },
    write: async (file, text) => {
      const res = await fetch(`/__editor/save?file=${encodeURIComponent(file)}&${pq}`, { method: 'POST', body: text, headers: { 'Content-Type': 'application/json' } });
      if (!res.ok) {
        const msg = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(msg.error ?? `HTTP ${res.status}`);
      }
    },
  };
}

/* ------------------------------------------------------------ static (read-only) */

export function staticProject(id: string): Project {
  return {
    kind: 'static', label: 'Preview', id, canSave: false, canStoreImages: false,
    readDatabase: loadDatabase, readMap: loadMap, readAssets: loadAssets, readFile: (p) => fetchBlob(projectPath(p, id)),
    writeFile: async () => { throw new Error('This copy of the editor can’t save files.'); },
    listMaps: async () => [],
    listAudio: audioManifest,
    write: async () => { throw new Error('This copy of the editor can’t save files.'); },
  };
}

/* ------------------------------------------------------------ project folder */

// The File System Access API isn't in TypeScript's standard DOM types yet, so describe the parts we use.
type Perm = 'granted' | 'denied' | 'prompt';
interface Writable { write(data: string | Blob): Promise<void>; close(): Promise<void> }
interface FileHandle { kind: 'file'; name: string; getFile(): Promise<File>; createWritable(): Promise<Writable> }
export interface DirHandle {
  kind: 'directory';
  name: string;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FileHandle>;
  removeEntry?(name: string, o?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<{ kind: string; name: string }>;
  queryPermission?(d: { mode: 'readwrite' }): Promise<Perm>;
  requestPermission?(d: { mode: 'readwrite' }): Promise<Perm>;
}
type PickerWindow = Window & { showDirectoryPicker?: (o?: { id?: string; mode?: 'readwrite' }) => Promise<DirHandle> };

export const canOpenFolders = (): boolean => typeof (window as PickerWindow).showDirectoryPicker === 'function';

/** Ask the user to pick their project folder. */
export async function pickFolder(): Promise<DirHandle> {
  return (window as PickerWindow).showDirectoryPicker!({ id: 'hd2d-project', mode: 'readwrite' });
}

/** Make sure we may read and write the folder; must be called from a click when it needs to ask. */
export async function ensurePermission(dir: DirHandle): Promise<boolean> {
  if (!dir.queryPermission) return true;
  if ((await dir.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  return (await dir.requestPermission?.({ mode: 'readwrite' })) === 'granted';
}

/** The engine folder (the one with "Map Editor.html" in it) and its public/ folder. */
export interface ProjectDirs { root: DirHandle; pub: DirHandle }

async function hasDir(dir: DirHandle, name: string): Promise<DirHandle | null> {
  try { return await dir.getDirectoryHandle(name); } catch { return null; }
}

/** Accept the engine folder itself, or its public/ folder (Update 165: games live in public/projects/<id>/). */
export async function findDataDir(dir: DirHandle): Promise<ProjectDirs | null> {
  const pub = await hasDir(dir, 'public');
  if (pub && await hasDir(pub, 'projects')) return { root: dir, pub };
  if (await hasDir(dir, 'projects')) return { root: dir, pub: dir };
  return null;
}

async function walk(dir: DirHandle, parts: string[], create: boolean): Promise<DirHandle> {
  let d = dir;
  for (const p of parts) d = await d.getDirectoryHandle(p, { create });
  return d;
}

async function readJSON<T>(dir: DirHandle, path: string[]): Promise<T> {
  let d = dir;
  for (const p of path.slice(0, -1)) d = await d.getDirectoryHandle(p);
  const file = await (await d.getFileHandle(path[path.length - 1])).getFile();
  return JSON.parse(await file.text()) as T;
}

async function writeAt(dir: DirHandle, parts: string[], data: string | Blob): Promise<void> {
  const w = await (await (await walk(dir, parts.slice(0, -1), true)).getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
  await w.write(data);
  await w.close();
}

async function copyFolder(from: DirHandle, to: DirHandle): Promise<void> {
  for await (const e of from.values()) {
    if (e.kind === 'directory') await copyFolder(await from.getDirectoryHandle(e.name), await to.getDirectoryHandle(e.name, { create: true }));
    else await writeAt(to, [e.name], await (await from.getFileHandle(e.name)).getFile());
  }
}

/** Making and changing projects in a folder opened from the page (File System Access API). */
export function folderProjects(dirs: ProjectDirs): ProjectOps {
  const top = () => walk(dirs.pub, ['projects'], true);
  const list = async (): Promise<ProjectList> => {
    let raw: unknown = null;
    try { raw = await readJSON<unknown>(await top(), ['projects.json']); } catch { /* none yet */ }
    const l = normalizeProjectList(raw);
    // Project folders the list doesn't mention yet.
    for await (const e of (await top()).values()) {
      if (e.kind === 'directory' && !l.projects.some((p) => p.id === e.name) && /^[a-z0-9][a-z0-9_-]*$/.test(e.name)) l.projects.push({ id: e.name, name: e.name });
    }
    return l;
  };
  const save = async (l: ProjectList) => writeAt(await top(), ['projects.json'], formatProjectList(l));
  const taken = async (id: string) => (await list()).projects.some((p) => p.id === id) || !!(await hasDir(await top(), id));
  return {
    list,
    create: async (id, name, files) => {
      if (await taken(id)) throw new Error(`A project called “${id}” already exists.`);
      const dir = await (await top()).getDirectoryHandle(id, { create: true });
      for (const [rel, text] of Object.entries(files)) await writeAt(dir, rel.split('/'), text);
      const l = await list(); l.projects.push({ id, name }); await save(l);
    },
    duplicate: async (from, id, name, progress) => {
      if (await taken(id)) throw new Error(`A project called “${id}” already exists.`);
      progress?.('Copying the project’s files…');
      await copyFolder(await (await top()).getDirectoryHandle(from), await (await top()).getDirectoryHandle(id, { create: true }));
      const l = await list(); l.projects.push({ id, name }); await save(l);
    },
    rename: async (id, name) => { const l = await list(); l.projects = l.projects.map((p) => (p.id === id ? { ...p, name } : p)); await save(l); },
    remove: async (id) => {
      const l = await list();
      if (l.projects.length < 2) throw new Error('The last project can’t be deleted.');
      const t = await top(), dir = await hasDir(t, id);
      if (dir) {
        // A copy in the engine folder's .trash/projects/ first, then gone from public/projects/.
        await copyFolder(dir, await walk(dirs.root, ['.trash', 'projects', `${id}-${trashStamp()}`], true));
        if (!t.removeEntry) throw new Error('This browser can’t delete folders from the page.');
        await t.removeEntry(id, { recursive: true });
      }
      l.projects = l.projects.filter((p) => p.id !== id);
      if (l.default === id) l.default = l.projects[0].id;
      await save(l);
    },
  };
}

export async function folderProject(dirs: ProjectDirs, id: string): Promise<Project> {
  const { root, pub } = dirs;
  const data = await walk(pub, ['projects', id, 'data'], true);
  return {
    kind: 'folder', label: root.name, id, projects: folderProjects(dirs), canSave: true, canStoreImages: true,
    readDatabase: () => readJSON<Database>(data, ['database.json']),
    readMap: async (name) => { const m = await readJSON<MapData>(data, ['maps', `${name}.json`]); migrateMap(m); return m; },
    readAssets: async () => {
      try { return normalizeAssets(await readJSON<AssetRegistry>(data, ['assets.json'])); } catch { return normalizeAssets(null); }
    },
    readFile: async (path) => {
      const parts = path.split('/');
      // The audio folders sit beside public/, in the engine folder itself.
      if (parts[0] === 'audio') return (await (await walk(root, parts.slice(0, -1), false)).getFileHandle(parts[parts.length - 1])).getFile();
      const at = projectPath(path, id).split('/');
      return (await (await walk(pub, at.slice(0, -1), false)).getFileHandle(at[at.length - 1])).getFile();
    },
    writeFile: async (path, blob) => writeAt(pub, projectPath(path, id).split('/'), blob),
    listAudio: async () => {
      const out: string[] = [];
      const scan = async (d: DirHandle, rel: string): Promise<void> => {
        for await (const e of d.values()) {
          if (e.name.startsWith('.')) continue;
          if (e.kind === 'directory') await scan(await d.getDirectoryHandle(e.name), `${rel}/${e.name}`);
          else if (/\.(ogg|mp3|wav|m4a|flac)$/i.test(e.name)) out.push(`${rel}/${e.name}`);
        }
      };
      if (root !== pub) { try { await scan(await root.getDirectoryHandle('audio'), 'audio'); } catch { /* no audio folder */ } }
      return out.sort();
    },
    listMaps: async () => {
      const out: string[] = [];
      try {
        const maps = await data.getDirectoryHandle('maps');
        for await (const entry of maps.values()) if (entry.kind === 'file' && entry.name.endsWith('.json')) out.push(entry.name.slice(0, -5));
      } catch { /* no maps folder yet */ }
      return out.sort();
    },
    removeMap: async (name) => {
      const maps = await data.getDirectoryHandle('maps');
      const file = await (await maps.getFileHandle(`${name}.json`)).getFile();
      // A copy in the engine folder's .trash/maps/ first.
      await writeAt(root, ['.trash', 'maps', `${name}-${trashStamp()}.json`], await file.text());
      if (!maps.removeEntry) throw new Error('This browser can’t delete files from the folder.');
      await maps.removeEntry(`${name}.json`);
    },
    write: async (file, text) => writeAt(data, file.split('/'), text),
  };
}

/** A file-name-safe date and time for copies in .trash/ (2026-11-04_10-37-05). */
export const trashStamp = (): string => new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');

/* ------------------------------------------------------------ remember the folder */

const DB = 'hd2d-editor', STORE = 'handles', KEY = 'project';

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function rememberFolder(dir: DirHandle): Promise<void> {
  try {
    const db = await idb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(dir, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* not fatal: the user just picks the folder again next time */ }
}

export async function recallFolder(): Promise<DirHandle | null> {
  try {
    const db = await idb();
    return await new Promise<DirHandle | null>((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve((req.result as DirHandle | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}
