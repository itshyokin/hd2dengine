/**
 * A project kept in the browser itself, for the hosted editor (GitHub Pages) on a tablet or phone, where the editor
 * can't open a folder. Files are kept by their place under public/ (projects/<id>/data/…, Update 165). It reads the hosted project's files and keeps every change in the browser's private storage
 * (the Origin Private File System) on top of them, so nothing is lost between visits.
 *
 * Changes go back to the PC as a zip (Project → Save changes as .zip: only what changed, laid out like the project
 * folder, to unzip over it). A zip of a project, or of changes made elsewhere, can be opened here too.
 */
import { loadAssets, loadDatabase, loadMap, normalizeAssets } from '../shared/dataFiles';
import { FIRST_PROJECT, PROJECT_LIST_PATH, type ProjectList, fetchProjectList, formatProjectList, normalizeProjectList, projectPath, withinProject } from '../shared/projects';
import { makeZip, readZip } from '../shared/zip';
import { migrateMap } from '../world/props';
import type { AssetRegistry, Database, MapData } from '../world/types';
import { audioManifest, type DirHandle, type Project, type ProjectOps } from './project';

const ROOT = 'hd2d-project';

/** Can this browser keep a project (private file storage that can be written)? */
export async function canKeepProject(): Promise<boolean> {
  try {
    const root = await opfsRoot();
    const f = await root.getFileHandle('.probe', { create: true });
    const w = await f.createWritable();
    await w.write('ok');
    await w.close();
    return true;
  } catch { return false; }
}

async function opfsRoot(): Promise<DirHandle> {
  const s = navigator.storage as StorageManager & { getDirectory?: () => Promise<unknown> };
  if (!s?.getDirectory) throw new Error('No private file storage in this browser');
  return ((await s.getDirectory()) as unknown as DirHandle).getDirectoryHandle(ROOT, { create: true });
}

async function dirOf(path: string, create: boolean): Promise<{ dir: DirHandle; name: string }> {
  const parts = path.split('/').filter(Boolean);
  let d = await opfsRoot();
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create });
  return { dir: d, name: parts[parts.length - 1] };
}

/** A changed file kept in the browser (null: it hasn't been changed here). `path` is relative to public/. */
export async function readLocal(path: string): Promise<File | null> {
  try { const { dir, name } = await dirOf(path, false); return await (await dir.getFileHandle(name)).getFile(); } catch { return null; }
}

export async function writeLocal(path: string, data: Blob | string | Uint8Array): Promise<void> {
  const { dir, name } = await dirOf(path, true);
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(data instanceof Uint8Array ? new Blob([data]) : data);
  await w.close();
  // Ask the browser not to clear its storage when space runs low (best effort).
  void navigator.storage?.persist?.().catch(() => false);
}

/** Git's own id for a file's contents (the same as GitHub's for that file). */
export async function blobSha(data: Uint8Array): Promise<string> {
  const head = new TextEncoder().encode(`blob ${data.length}\0`);
  const all = new Uint8Array(head.length + data.length);
  all.set(head); all.set(data, head.length);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Which version of each file this device's edit started from (its git id on GitHub, or 'new' for a file GitHub didn't
 * have). Push uses it to tell an edit apart from an old copy: a file whose GitHub version has moved on since is never
 * sent without asking. Files kept from before this was recorded have none, and count as "changed in both places".
 */
const BASED_FILE = '.sync/based.json';
export async function readBased(): Promise<Record<string, string>> {
  const f = await readLocal(BASED_FILE);
  try { return f ? (JSON.parse(await f.text()) as Record<string, string>) : {}; } catch { return {}; }
}
export async function writeBased(b: Record<string, string>): Promise<void> { await writeLocal(BASED_FILE, JSON.stringify(b)); }

/** Before the first edit of a file on this device: note the version it starts from (the one the site serves). */
async function noteEdit(path: string): Promise<void> {
  if (!/^projects\//.test(path)) return;
  const based = await readBased();
  if (path in based) return;
  // Already kept here from before versions were noted: leave it unknown (a push asks about it).
  if (await readLocal(path)) return;
  try {
    const res = await fetch(path, { cache: 'no-store' });
    based[path] = res.ok ? await blobSha(new Uint8Array(await res.arrayBuffer())) : 'new';
  } catch { return; }
  await writeBased(based);
}

/**
 * Update 162: files deleted on this device (paths relative to public/, e.g. data/maps/x.json). The hosted site still
 * serves them, so the map list leaves them out; Push to GitHub deletes them there, and Pull forgets the ones gone.
 */
const DELETED_FILE = '.sync/deleted.json';
export async function readDeleted(): Promise<string[]> {
  const f = await readLocal(DELETED_FILE);
  try { const v = f ? (JSON.parse(await f.text()) as unknown) : []; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}
export async function writeDeleted(list: string[]): Promise<void> { await writeLocal(DELETED_FILE, JSON.stringify([...new Set(list)].sort())); }

async function removeLocal(path: string): Promise<void> {
  try {
    const { dir, name } = await dirOf(path, false);
    await (dir as DirHandle & { removeEntry(n: string): Promise<void> }).removeEntry(name);
  } catch { /* not kept here */ }
}

/** Every file changed in the browser, as paths relative to public/ (with `id`: only that project's). */
export async function changedFiles(id?: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: DirHandle, prefix: string): Promise<void> => {
    for await (const e of d.values()) {
      if (e.kind === 'file') { if (prefix) out.push(prefix + e.name); }
      else await walk(await d.getDirectoryHandle(e.name), `${prefix}${e.name}/`);
    }
  };
  try { await walk(await opfsRoot(), ''); } catch { /* nothing kept yet */ }
  const mine = id ? `projects/${id}/` : 'projects/';
  return out.filter((p) => p.startsWith(mine) || (!id && p === PROJECT_LIST_PATH)).sort();
}

/**
 * Update 165: changes kept on this device from before projects (data/…, assets/… for the one game there was) move
 * into the first project's folder, with the versions they started from and the deleted maps, so nothing is lost.
 */
export async function moveLegacyChanges(): Promise<number> {
  const old: string[] = [];
  const walk = async (d: DirHandle, prefix: string): Promise<void> => {
    for await (const e of d.values()) {
      if (e.kind === 'file') { if (prefix) old.push(prefix + e.name); }
      else await walk(await d.getDirectoryHandle(e.name), `${prefix}${e.name}/`);
    }
  };
  try { const root = await opfsRoot(); for (const top of ['data', 'assets']) { try { await walk(await root.getDirectoryHandle(top), `${top}/`); } catch { /* none */ } } } catch { return 0; }
  const moved = (p: string) => projectPath(p, FIRST_PROJECT);
  let n = 0;
  for (const p of old) {
    const to = moved(p);
    if (to === p) continue;
    const f = await readLocal(p);
    if (f) { if (!(await readLocal(to))) await writeLocal(to, f); await removeLocal(p); n++; }
  }
  if (!n) return 0;
  const based = await readBased();
  await writeBased(Object.fromEntries(Object.entries(based).map(([k, v]) => [moved(k), v])));
  await writeDeleted((await readDeleted()).map(moved));
  return n;
}

/** One project's changes as a zip laid out like the engine folder (public/projects/<id>/…), to unzip over it. */
export async function changesZip(id: string): Promise<Blob> {
  const files = await Promise.all((await changedFiles(id)).map(async (p) => ({ path: `public/${p}`, data: (await readLocal(p))! })));
  return makeZip(files.filter((f) => f.data));
}

/**
 * Open a zip into project `id`: a zip of its project folder (data/…, assets/…), of the engine folder or its public/
 * folder (only this project's files are taken; an older one with public/data is taken too), or a changes zip. The
 * files are kept in the browser, over the hosted ones. Returns how many were taken.
 */
export async function importZip(file: Blob, id: string): Promise<number> {
  const entries = await readZip(file);
  let n = 0;
  for (const e of entries) {
    const p = e.path;
    let rel: string | null = null;
    const at = p.indexOf('projects/');
    if (at >= 0 && (at === 0 || p[at - 1] === '/')) rel = withinProject(p.slice(at), id);
    else {
      const i = p.lastIndexOf('public/');
      if (i >= 0) rel = p.slice(i + 'public/'.length);
      else {
        // No public/ folder: data/… and assets/… at the top, or one folder down (a zipped project or "public" folder).
        const m = /^(?:[^/]+\/)?((?:data|assets)\/.+)$/.exec(p);
        if (m) rel = m[1];
      }
    }
    if (!rel || !/^(data|assets)\//.test(rel) || rel.includes('..')) continue;
    const to = projectPath(rel, id);
    if (to === rel) continue; // one of the engine's own shared files
    await writeLocal(to, e.data);
    n++;
  }
  return n;
}

/** Forget every change to project `id` kept in the browser (back to the hosted project). */
export async function discardChanges(id: string): Promise<void> {
  const pre = `projects/${id}/`;
  try {
    const dir = (await (await opfsRoot()).getDirectoryHandle('projects')) as DirHandle & { removeEntry(name: string, o?: { recursive?: boolean }): Promise<void> };
    await dir.removeEntry(id, { recursive: true });
  } catch { /* nothing kept */ }
  const based = await readBased();
  await writeBased(Object.fromEntries(Object.entries(based).filter(([k]) => !k.startsWith(pre))));
  await writeDeleted((await readDeleted()).filter((p) => !p.startsWith(pre)));
}

async function fetchBlob(path: string): Promise<Blob> {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Couldn't load ${path} (HTTP ${res.status})`);
  return res.blob();
}

/** A hosted list written when the site is built (a project's data/maps.json or data/files.json). */
async function hostedList(path: string): Promise<string[]> {
  try {
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) return [];
    const list = (await res.json()) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

const json = async <T>(f: File): Promise<T> => JSON.parse(await f.text()) as T;

/** The projects: this device's list if it changed one, else the hosted one. */
export async function projectList(): Promise<ProjectList> {
  const f = await readLocal(PROJECT_LIST_PATH);
  if (f) { try { return normalizeProjectList(await json<unknown>(f)); } catch { /* fall back */ } }
  return fetchProjectList();
}
const saveList = async (l: ProjectList) => { await noteEdit(PROJECT_LIST_PATH); await writeLocal(PROJECT_LIST_PATH, formatProjectList(l)); };

/** Every file of a project as this device sees it: the hosted ones (not deleted here) and the ones kept here. */
async function projectFiles(id: string): Promise<string[]> {
  const gone = new Set(await readDeleted());
  const hosted = (await hostedList(projectPath('data/files.json', id))).map((f) => projectPath(f, id)).filter((p) => !gone.has(p));
  return [...new Set([...hosted, ...await changedFiles(id)])].sort();
}

/**
 * Projects on a tablet: changes are kept here and sent with Push to GitHub. Delete marks every file of the project
 * deleted (GitHub deletes them at the next Push); Duplicate copies every file into the new project here (big
 * projects take a while: the pictures and sounds come from the site).
 */
function browserProjects(): ProjectOps {
  const taken = async (id: string) => (await projectList()).projects.some((p) => p.id === id);
  return {
    list: projectList,
    create: async (id, name, files) => {
      if (await taken(id)) throw new Error(`A project called “${id}” already exists.`);
      for (const [rel, text] of Object.entries(files)) { const p = projectPath(rel, id); await noteEdit(p); await writeLocal(p, text); }
      const l = await projectList(); l.projects.push({ id, name }); await saveList(l);
    },
    duplicate: async (from, id, name, progress) => {
      if (await taken(id)) throw new Error(`A project called “${id}” already exists.`);
      const files = await projectFiles(from);
      let n = 0;
      for (const p of files) {
        const rel = withinProject(p, from);
        if (!rel) continue;
        progress?.(`Copying ${++n} of ${files.length}: ${rel.split('/').pop()}`);
        const to = projectPath(rel, id);
        await noteEdit(to);
        await writeLocal(to, (await readLocal(p)) ?? await fetchBlob(p));
      }
      const l = await projectList(); l.projects.push({ id, name }); await saveList(l);
    },
    rename: async (id, name) => { const l = await projectList(); l.projects = l.projects.map((p) => (p.id === id ? { ...p, name } : p)); await saveList(l); },
    remove: async (id) => {
      const l = await projectList();
      if (l.projects.length < 2) throw new Error('The last project can’t be deleted.');
      const hosted = new Set((await hostedList(projectPath('data/files.json', id))).map((f) => projectPath(f, id)));
      await discardChanges(id);
      await writeDeleted([...(await readDeleted()), ...hosted]);
      l.projects = l.projects.filter((p) => p.id !== id);
      if (l.default === id) l.default = l.projects[0].id;
      await saveList(l);
    },
  };
}

/**
 * What Push and Pull work on for project `id`: its own files, the projects list, and the files of projects deleted on
 * this device (so the deletion reaches GitHub).
 */
export async function syncScope(id: string): Promise<(path: string) => boolean> {
  const ids = new Set((await projectList()).projects.map((p) => p.id));
  return (p) => {
    if (p === PROJECT_LIST_PATH || p.startsWith(`projects/${id}/`)) return true;
    const m = /^projects\/([^/]+)\//.exec(p);
    return !!m && !ids.has(m[1]);
  };
}

export function browserProject(id: string): Project {
  const at = (p: string) => projectPath(p, id);
  return {
    kind: 'browser', label: 'On this device', id, projects: browserProjects(), canSave: true, canStoreImages: true,
    listAudio: audioManifest,
    readDatabase: async () => { const f = await readLocal(at('data/database.json')); return f ? json<Database>(f) : loadDatabase(); },
    readMap: async (name) => {
      const f = await readLocal(at(`data/maps/${name}.json`));
      if (!f) return loadMap(name);
      const m = await json<MapData>(f);
      migrateMap(m);
      return m;
    },
    readAssets: async () => {
      const f = await readLocal(at('data/assets.json'));
      if (!f) return loadAssets();
      try { return normalizeAssets(await json<AssetRegistry>(f)); } catch { return normalizeAssets(null); }
    },
    readFile: async (path) => (await readLocal(at(path))) ?? fetchBlob(at(path)),
    writeFile: async (path, blob) => { await noteEdit(at(path)); await writeLocal(at(path), blob); },
    write: async (file, text) => {
      const path = at(`data/${file}`);
      await noteEdit(path); await writeLocal(path, text);
      // Written again after being deleted (a map made with the same name): no longer deleted.
      const gone = await readDeleted();
      if (gone.includes(path)) await writeDeleted(gone.filter((p) => p !== path));
    },
    removeMap: async (name) => {
      const path = at(`data/maps/${name}.json`);
      await removeLocal(path);
      // Only the hosted project's own maps need remembering (one made on this device is simply gone).
      if ((await hostedList(at('data/maps.json'))).includes(name)) await writeDeleted([...(await readDeleted()), path]);
      const based = await readBased();
      if (path in based) { delete based[path]; await writeBased(based); }
    },
    listMaps: async () => {
      const dir = at('data/maps/');
      const name = (p: string) => (p.startsWith(dir) && p.endsWith('.json') && !p.slice(dir.length).includes('/') ? p.slice(dir.length, -5) : null);
      const local = (await changedFiles(id)).map(name).filter((n): n is string => !!n);
      const gone = new Set((await readDeleted()).map(name).filter((n): n is string => !!n));
      return [...new Set([...(await hostedList(at('data/maps.json'))).filter((n) => !gone.has(n)), ...local])].sort();
    },
  };
}
