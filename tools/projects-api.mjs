/**
 * Projects on disk (Update 165), shared by the dev server (vite.config.ts) and the editor server (editor-server.mjs).
 *
 *   public/projects/projects.json          { "default": "titamas", "projects": [{ "id", "name" }] }
 *   public/projects/<id>/data/…            database.json, assets.json, settings.json, maps/*.json
 *   public/projects/<id>/assets/…          imported pictures, sounds and models
 *
 * Endpoints (all take ?project=<id> where a project is meant; without it, the default project):
 *   GET  /__editor/projects                          → the list
 *   POST /__editor/projects?op=new&id=&name=          body { files: { "data/database.json": "…", … } }
 *   POST /__editor/projects?op=duplicate&from=&id=&name=
 *   POST /__editor/projects?op=rename&id=&name=
 *   POST /__editor/projects?op=delete&id=             → moved into .trash/projects/
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const FIRST_PROJECT = 'titamas';
export const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(id);

export const projectsDir = (root) => path.join(root, 'public', 'projects');
export const projectDir = (root, id) => path.join(projectsDir(root), id);
export const dataDir = (root, id) => path.join(projectDir(root, id), 'data');
const listFile = (root) => path.join(projectsDir(root), 'projects.json');

const stamp = () => new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
const exists = (p) => fs.access(p).then(() => true, () => false);

/** The list, with any project folder on disk that it doesn't mention added at the end. */
export async function readList(root) {
  let list = { default: FIRST_PROJECT, projects: [] };
  try { list = { ...list, ...JSON.parse(await fs.readFile(listFile(root), 'utf8')) }; } catch { /* no list yet */ }
  const projects = (Array.isArray(list.projects) ? list.projects : []).filter((p) => p && validId(p.id));
  for (const e of await fs.readdir(projectsDir(root), { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() && validId(e.name) && !projects.some((p) => p.id === e.name) && await exists(path.join(dataDir(root, e.name), 'database.json'))) projects.push({ id: e.name, name: e.name });
  }
  if (!projects.length) projects.push({ id: FIRST_PROJECT, name: 'Titamas' });
  return { default: projects.some((p) => p.id === list.default) ? list.default : projects[0].id, projects };
}

export async function writeList(root, list) {
  await fs.mkdir(projectsDir(root), { recursive: true });
  await fs.writeFile(listFile(root), JSON.stringify(list, null, 2) + '\n', 'utf8');
}

/** The project a request is about (?project=<id>), else the default one. */
export async function projectOf(root, url) {
  const q = url.searchParams.get('project');
  if (q) { if (!validId(q)) throw new Error('Invalid project'); return q; }
  return (await readList(root)).default;
}

async function copyDir(from, to) {
  await fs.mkdir(to, { recursive: true });
  for (const e of await fs.readdir(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) await copyDir(a, b); else await fs.copyFile(a, b);
  }
}

/** A project's own file path (data/…, assets/…) → its place on disk, refusing anything outside the project. */
function fileIn(root, id, rel) {
  if (!/^(?:data|assets)\/[A-Za-z0-9_./-]+$/.test(rel) || rel.includes('..')) throw new Error(`Invalid file name: ${rel}`);
  return path.join(projectDir(root, id), rel);
}

/** Handles /__editor/projects; returns false for anything else. */
export async function handleProjects(root, url, req, send, readBody) {
  if (url.pathname !== '/__editor/projects') return false;
  if (req.method === 'GET') { send(200, await readList(root)); return true; }
  if (req.method !== 'POST') { send(405, { error: 'Method not allowed' }); return true; }
  const op = url.searchParams.get('op'), id = url.searchParams.get('id') ?? '', name = (url.searchParams.get('name') ?? '').trim();
  if (!validId(id)) { send(400, { error: 'Invalid project id' }); return true; }
  const list = await readList(root);
  const has = list.projects.some((p) => p.id === id);
  if (op === 'new' || op === 'duplicate') {
    if (has || await exists(projectDir(root, id))) { send(409, { error: `A project called “${id}” already exists.` }); return true; }
    if (op === 'duplicate') {
      const from = url.searchParams.get('from') ?? '';
      if (!validId(from) || !(await exists(projectDir(root, from)))) { send(404, { error: 'No such project to copy' }); return true; }
      await copyDir(projectDir(root, from), projectDir(root, id));
    } else {
      const body = JSON.parse((await readBody(req)) || '{}');
      for (const [rel, text] of Object.entries(body.files ?? {})) {
        const f = fileIn(root, id, rel);
        await fs.mkdir(path.dirname(f), { recursive: true });
        await fs.writeFile(f, String(text), 'utf8');
      }
    }
    list.projects.push({ id, name: name || id });
    await writeList(root, list);
    console.log(`${op === 'new' ? 'Made' : 'Copied into'} public/projects/${id}/`);
    send(200, { ok: true, list });
    return true;
  }
  if (!has) { send(404, { error: 'No such project' }); return true; }
  if (op === 'rename') {
    if (!name) { send(400, { error: 'Give the project a name' }); return true; }
    list.projects = list.projects.map((p) => (p.id === id ? { ...p, name } : p));
    await writeList(root, list);
    send(200, { ok: true, list });
    return true;
  }
  if (op === 'delete') {
    if (list.projects.length < 2) { send(400, { error: 'The last project can’t be deleted.' }); return true; }
    const trash = path.join(root, '.trash', 'projects');
    await fs.mkdir(trash, { recursive: true });
    if (await exists(projectDir(root, id))) await fs.rename(projectDir(root, id), path.join(trash, `${id}-${stamp()}`));
    list.projects = list.projects.filter((p) => p.id !== id);
    if (list.default === id) list.default = list.projects[0].id;
    await writeList(root, list);
    console.log(`Moved public/projects/${id}/ to .trash/projects/`);
    send(200, { ok: true, list });
    return true;
  }
  send(400, { error: 'Unknown project operation' });
  return true;
}
