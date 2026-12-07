import { defineConfig, type Plugin } from 'vite';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
// Shared with tools/editor-server.mjs.
import { dataDir, handleProjects, projectDir, projectOf, readList } from './tools/projects-api.mjs';

const ROOT = path.resolve('.');
const AUDIO_DIR = path.resolve('audio');
const AUDIO_EXT = /\.(ogg|mp3|wav|m4a|flac)$/i;

/** Every sound file under audio/ (music, ambience, footsteps, sound_effects/…, voices, spells), as "audio/…" paths. */
async function listAudio(dir = AUDIO_DIR, rel = 'audio'): Promise<string[]> {
  const out: string[] = [];
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) out.push(...await listAudio(path.join(dir, e.name), `${rel}/${e.name}`));
    else if (AUDIO_EXT.test(e.name)) out.push(`${rel}/${e.name}`);
  }
  return out.sort();
}

/**
 * Dev-server endpoints that let the editor save straight into the project's folder, public/projects/<id>/ (Update 165;
 * each takes ?project=<id>, see tools/projects-api.mjs for the projects themselves).
 *   GET  /__editor/maps                     → ["map001", ...]
 *   POST /__editor/save?file=maps/x.json    → writes the request body
 *   POST /__editor/upload?file=assets/props/x.png → writes an imported image (or sound)
 *   POST /__editor/delete?file=maps/x.json  → moves a map into .trash/maps/ (Update 162)
 * Only database.json, assets.json, maps/*.json, assets/(props|tiles|icons|characters|weapons/custom)/*.png, assets/props/*.glb|fbx, assets/models/(any folders)/*.glb|fbx and assets/audio/* can be written.
 */
function editorApi(): Plugin {
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  const readBytes = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  const readBody = async (req: IncomingMessage) => (await readBytes(req)).toString('utf8');

  return {
    name: 'editor-api',
    configureServer(server) {
      // Saving from the editor shouldn't make Vite reload the editor page.
      server.watcher.unwatch(path.resolve('public/projects'));
      server.watcher.unwatch(path.resolve('public/assets'));
      // Projects' files (Update 165): Vite only knows the public files it saw at start (and the projects folder isn't
      // watched), so files saved, made or copied this session (maps, models, new projects) are served straight from disk.
      const TYPES: Record<string, string> = { '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
        '.glb': 'model/gltf-binary', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4' };
      server.middlewares.use(async (req, res, next) => {
        let url = '';
        try { url = decodeURI((req.url ?? '').split('?')[0]); } catch { return next(); }
        if (!url.startsWith('/projects/') || url.includes('..')) return next();
        try {
          const data = await fs.readFile(path.join(ROOT, 'public', url));
          res.setHeader('Content-Type', TYPES[path.extname(url).toLowerCase()] ?? 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-store');
          res.end(data);
        } catch { send(res, 404, { error: 'Not found' }); }
      });
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/__editor/')) return next();
        try {
          const url = new URL(req.url, 'http://localhost');
          if (url.pathname === '/__editor/ping') return send(res, 200, { ok: true });
          if (req.method === 'GET' && url.pathname === '/__editor/audio') return send(res, 200, await listAudio());
          if (await handleProjects(ROOT, url, req, (status: number, body: unknown) => send(res, status, body), readBody)) return;
          const DATA_DIR: string = dataDir(ROOT, await projectOf(ROOT, url));
          if (req.method === 'GET' && url.pathname === '/__editor/maps') {
            const files = await fs.readdir(path.join(DATA_DIR, 'maps')).catch(() => [] as string[]);
            return send(res, 200, files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort());
          }
          if (req.method === 'POST' && url.pathname === '/__editor/save') {
            const file = url.searchParams.get('file') ?? '';
            if (!/^(database|assets|maps\/[A-Za-z0-9_-]+)\.json$/.test(file)) return send(res, 400, { error: 'Invalid file name' });
            const body = await readBody(req);
            JSON.parse(body); // refuse anything that isn't valid JSON
            const target = path.join(DATA_DIR, file);
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, body, 'utf8');
            return send(res, 200, { ok: true });
          }
          if (req.method === 'POST' && url.pathname === '/__editor/delete') {
            const m = /^maps\/([A-Za-z0-9_-]+)\.json$/.exec(url.searchParams.get('file') ?? '');
            if (!m) return send(res, 400, { error: 'Invalid file name' });
            const from = path.join(DATA_DIR, 'maps', `${m[1]}.json`), trash = path.resolve('.trash', 'maps');
            await fs.mkdir(trash, { recursive: true });
            await fs.rename(from, path.join(trash, `${m[1]}-${new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-')}.json`));
            return send(res, 200, { ok: true });
          }
          if (req.method === 'POST' && url.pathname === '/__editor/upload') {
            const file = url.searchParams.get('file') ?? '';
            if (!/^assets\/(?:(?:props|tiles|icons|characters|enemies|weapons\/custom)\/[A-Za-z0-9_.-]+\.png|props\/[A-Za-z0-9_.-]+\.(?:glb|fbx)|models\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:glb|fbx)|audio\/[A-Za-z0-9_.-]+\.(?:ogg|mp3|wav|m4a))$/.test(file)) return send(res, 400, { error: 'Invalid file name' });
            const target = path.join(projectDir(ROOT, await projectOf(ROOT, url)), file);
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, await readBytes(req));
            return send(res, 200, { ok: true });
          }
          send(res, 404, { error: 'Unknown editor endpoint' });
        } catch (err) {
          send(res, 500, { error: String(err) });
        }
      });
    },
  };
}

/** Every file under a folder, as paths relative to it. */
async function listFiles(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) out.push(...await listFiles(path.join(dir, e.name), `${rel}${e.name}/`));
    else out.push(rel + e.name);
  }
  return out.sort();
}

/**
 * Built site: each project's data/maps.json lists its maps, and data/files.json every file it has (the hosted editor
 * can't list folders: the map list, and Duplicate project on a tablet, use them).
 */
function mapsManifest(): Plugin {
  return {
    name: 'maps-manifest',
    apply: 'build',
    async closeBundle() {
      for (const { id } of (await readList(ROOT)).projects as { id: string }[]) {
        const names = (await fs.readdir(path.join(dataDir(ROOT, id), 'maps')).catch(() => [] as string[])).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
        const out = path.resolve('dist/projects', id, 'data');
        await fs.mkdir(out, { recursive: true });
        await fs.writeFile(path.join(out, 'maps.json'), JSON.stringify(names) + '\n', 'utf8');
        const files = (await listFiles(projectDir(ROOT, id))).filter((f) => /^(?:data|assets)\//.test(f) && f !== 'data/files.json');
        await fs.writeFile(path.join(out, 'files.json'), JSON.stringify(files) + '\n', 'utf8');
      }
      await fs.mkdir(path.resolve('dist/data'), { recursive: true });
      // The project's audio folders, and their list (the hosted editor can't look inside folders).
      const sounds = await listAudio();
      for (const f of sounds) { const to = path.resolve('dist', f); await fs.mkdir(path.dirname(to), { recursive: true }); await fs.copyFile(path.resolve(f), to); }
      await fs.writeFile(path.resolve('dist/data/audio.json'), JSON.stringify(sounds) + '\n', 'utf8');
      // The Character Builder (one self-contained page) comes along, for the online editor's toolbar link.
      try { await fs.copyFile(path.resolve('Character Builder.html'), path.resolve('dist/character-builder.html')); } catch { /* not in this project */ }
    },
  };
}

export default defineConfig({
  // Relative paths so the built game runs from any folder,
  // and later inside Tauri (Windows) or Capacitor (Android).
  base: './',
  plugins: [editorApi(), mapsManifest()],
  build: {
    target: 'es2020',
    rollupOptions: { input: { main: path.resolve('index.html'), editor: path.resolve('editor.html') } },
  },
  // `host: true` lets a phone on the same Wi-Fi open the dev server.
  server: { host: true },
});
