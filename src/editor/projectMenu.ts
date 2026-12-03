/**
 * The toolbar's Project window. Update 165: the games in this engine (New, Open, Save as / Duplicate, Rename, Delete);
 * on the hosted editor also Push / Pull to GitHub and the zips, for the project that's open.
 */
import { changedFiles, changesZip, discardChanges, importZip } from './browserProject';
import { confirmModal, field, h, openModal, textInput, toast } from './dom';
import type { EditorStore } from './store';
import { save } from './io';
import { githubSection } from './githubPanel';
import { formatAssets, formatDatabase, formatMap, normalizeAssets } from '../shared/dataFiles';
import { type ProjectList, projectIdFrom, rememberProject } from '../shared/projects';
import type { Database, MapData } from '../world/types';

function download(blob: Blob, name: string): void {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

const stamp = () => { const d = new Date(), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A new, nearly empty game: a database with a hero and one grass map to start on. */
export function newProjectFiles(name: string): Record<string, string> {
  const db = { title: name, startMap: 'map001', start: { x: 12.5, z: 9.5, dir: 'down' }, startHour: 9, player: 'hero', characters: { hero: { name: 'Hero' } } } as unknown as Database;
  const map: MapData = {
    name: 'First Map', width: 24, height: 18, terrain: Array.from({ length: 18 }, () => '.'.repeat(24)),
    props: [], lights: [], events: [], border: { kind: 'forest', seed: Math.floor(Math.random() * 1000) },
  };
  return { 'data/database.json': formatDatabase(db), 'data/maps/map001.json': formatMap(map), 'data/assets.json': formatAssets(normalizeAssets(null)) };
}

/** Open another project: the editor reloads with it (and remembers it for next time). */
function openProject(store: EditorStore, id: string): void {
  const go = () => {
    rememberProject(id);
    const q = new URLSearchParams(location.search);
    q.delete('map'); q.set('project', id);
    location.search = q.toString();
  };
  if (!store.dirty && !store.dbDirty) { go(); return; }
  confirmModal('Save first?', `“${store.mapName}” or the Database has unsaved changes. Save them, then open the other project?`, 'Save and open', () => {
    void save(store).then(() => { if (!store.dirty && !store.dbDirty) go(); });
  });
}

/** Ask for a name; `run` gets the name and a folder id that isn't taken. */
function nameDialog(title: string, okLabel: string, start: string, list: ProjectList, showId: boolean, run: (name: string, id: string) => Promise<void>): void {
  let name = start;
  const ids = list.projects.map((p) => p.id);
  const idNote = h('p', { class: 'hint' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const showNote = () => { idNote.textContent = showId ? `Kept in public/projects/${projectIdFrom(name, ids)}/` : ''; };
  const input = textInput(name, (v) => { name = v; showNote(); }, { 'aria-label': 'Project name' });
  input.addEventListener('input', () => { name = input.value; showNote(); });
  showNote();
  let busy = false;
  openModal(title, h('div', { class: 'form' }, field('Name', input), idNote, err), [
    { label: 'Cancel' },
    { label: okLabel, primary: true, onClick: () => {
      if (busy) return false;
      const n = name.trim();
      if (!n) { err.textContent = 'Give it a name.'; return false; }
      busy = true; err.textContent = 'Working…';
      run(n, projectIdFrom(n, ids)).then(() => { err.closest('.overlay')?.remove(); }, (e) => { busy = false; err.textContent = why(e); });
      return false;
    } },
  ]);
  setTimeout(() => { input.focus(); input.select(); }, 30);
}

function projectsSection(store: EditorStore, list: ProjectList, reopen: () => void): HTMLElement {
  const ops = store.project.projects!;
  const here = store.project.id;
  const rows = list.projects.map((p) => {
    const isHere = p.id === here;
    return h('div', { class: 'project-row' + (isHere ? ' current' : '') },
      h('div', { class: 'project-row-name' }, h('strong', {}, p.name), ' ', h('code', {}, p.id), isHere ? h('span', { class: 'project-open-tag' }, 'open now') : null,
        list.default === p.id ? h('span', { class: 'hint' }, ' · plays first on the site') : null),
      h('div', { class: 'project-row-actions' },
        isHere ? null : h('button', { type: 'button', class: 'btn primary', onclick: () => openProject(store, p.id) }, 'Open'),
        h('button', { type: 'button', class: 'btn', onclick: () => nameDialog('Rename project', 'Rename', p.name, list, false, async (n) => { await ops.rename(p.id, n); toast(`Renamed to “${n}”`); reopen(); }) }, 'Rename'),
        h('button', { type: 'button', class: 'btn danger', disabled: isHere || list.projects.length < 2, title: isHere ? 'Open another project first' : '',
          onclick: () => confirmModal(`Delete “${p.name}”?`, store.project.kind === 'browser'
            ? 'Its files are deleted from GitHub at your next Push (a copy stays in GitHub’s history).'
            : `Its folder public/projects/${p.id}/ moves into the .trash folder (not deleted for good).`, 'Delete project', () => {
            void ops.remove(p.id).then(() => { toast(`Deleted “${p.name}”`); reopen(); }, (e) => toast(why(e), 'error'));
          }, true) }, 'Delete')));
  });
  const current = list.projects.find((p) => p.id === here);
  return h('div', { class: 'project-list' },
    h('div', { class: 'section-label' }, 'Projects'),
    ...rows,
    h('div', { class: 'project-actions' },
      h('button', { type: 'button', class: 'btn primary', onclick: () => nameDialog('New project', 'Create and open', 'New Game', list, true, async (n, id) => {
        await ops.create(id, n, newProjectFiles(n));
        toast(`Made “${n}”`);
        openProject(store, id);
      }) }, 'New project…'),
      h('button', { type: 'button', class: 'btn', title: 'A copy of the open project, with all its maps, Database and imported files', onclick: () => nameDialog('Save as / Duplicate', 'Copy and open', `${current?.name ?? here} copy`, list, true, async (n, id) => {
        const unsaved = store.dirty || store.dbDirty;
        if (unsaved) await save(store);
        await ops.duplicate(here, id, n, (t) => toast(t));
        toast(`Copied into “${n}”`);
        openProject(store, id);
      }) }, 'Save as / Duplicate…')));
}

export async function projectMenu(store: EditorStore): Promise<void> {
  const p = store.project;
  let close = () => {};
  const reopen = () => { close(); void projectMenu(store); };
  let list: ProjectList | null = null;
  try { list = p.projects ? await p.projects.list() : null; } catch (e) { toast(why(e), 'error'); }
  const parts: Node[] = [];
  if (list) parts.push(projectsSection(store, list, reopen));
  if (p.kind === 'browser') parts.push(...await deviceSection(store, () => close()));
  close = openModal('Project', h('div', { class: 'project-menu' }, ...parts), [{ label: 'Close', primary: true }], undefined, { wide: true });
}

/** The hosted editor: changes kept on this device, Push / Pull, and the zips (all for the open project). */
async function deviceSection(store: EditorStore, closeAll: () => void): Promise<Node[]> {
  const id = store.project.id;
  const files = await changedFiles(id);
  const unsaved = store.dirty || store.dbDirty;
  const list = h('ul', { class: 'project-files' }, ...files.slice(0, 40).map((f) => h('li', {}, h('code', {}, `public/${f}`))),
    ...(files.length > 40 ? [h('li', {}, `…and ${files.length - 40} more`)] : []));
  const saveZip = async () => {
    if (unsaved) await save(store);
    const now = await changedFiles(id);
    if (!now.length) { toast('Nothing has been changed on this device yet'); return; }
    download(await changesZip(id), `${id}-changes_${stamp()}.zip`);
    toast(`Saved ${now.length} changed file${now.length === 1 ? '' : 's'} as a zip`);
  };
  const openZip = () => {
    const input = h('input', { type: 'file', accept: '.zip,application/zip' });
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const n = await importZip(f, id);
        if (!n) { toast('No files for this project in that zip (it needs data or assets folders inside)', 'error'); return; }
        toast(`Opened ${n} file${n === 1 ? '' : 's'}; reloading…`);
        closeAll();
        setTimeout(() => location.reload(), 900);
      } catch (err) { toast(`Couldn’t open it: ${why(err)}`, 'error'); }
    });
    input.click();
  };
  const discard = () => confirmModal('Go back to the hosted project?', 'Every change to this project kept on this device is forgotten (save them as a zip first if you want them). The editor reloads with the project as it is on GitHub.', 'Forget my changes', async () => {
    await discardChanges(id);
    store.dirty = false; store.dbDirty = false;
    location.reload();
  }, true);
  return [
    h('p', { class: 'modal-text' }, 'This editor keeps your changes in this browser, on this device, so they’re still here next time. Push them to GitHub from here (below), or save them as a zip to unzip into the engine folder on your PC. Both work on the open project.'),
    githubSection(store, () => { closeAll(); void projectMenu(store); }),
    h('div', { class: 'section-label' }, files.length ? `Kept on this device (${files.length})` : 'Nothing changed in this project on this device yet'),
    files.length ? list : h('span'),
    unsaved ? h('p', { class: 'hint' }, 'The open map has unsaved changes: saving the zip saves them first.') : h('span'),
    h('div', { class: 'project-actions' },
      h('button', { type: 'button', class: 'btn primary', onclick: () => void saveZip() }, 'Save changes as .zip'),
      h('button', { type: 'button', class: 'btn', onclick: openZip }, 'Open project .zip…'),
      h('button', { type: 'button', class: 'btn danger', onclick: discard, disabled: !files.length }, 'Forget my changes…')),
    h('p', { class: 'hint' }, 'Open project .zip takes a zip of this project’s folder (or of the engine folder, or a changes zip from another device). Its maps, database and imported files replace the ones here.'),
  ];
}
