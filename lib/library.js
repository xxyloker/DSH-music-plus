/**
 * Local music library: directory scanning, stable track ids, metadata cache,
 * path-safe id resolution and optional transcode lookup.
 */
import { existsSync, statSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import { basename, delimiter, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readAudioMetadata } from './metadata.js';
import { createTranscoder } from './transcode.js';

export const SUPPORTED_AUDIO_TYPES = new Map([
  ['mp3', 'audio/mpeg'],
  ['wma', 'audio/x-ms-wma'],
  ['wav', 'audio/wav'],
  ['aac', 'audio/aac'],
  ['flac', 'audio/flac'],
  ['m4a', 'audio/mp4'],
  ['m4b', 'audio/mp4'],
  ['ogg', 'audio/ogg'],
  ['oga', 'audio/ogg'],
  ['opus', 'audio/ogg'],
  ['webm', 'audio/webm'],
  ['weba', 'audio/webm'],
]);

export const MAX_SCAN_TRACKS = 5000;
const MAX_SCAN_DEPTH = 8;
const METADATA_CONCURRENCY = 8;
const DEFAULT_CACHE_TTL_MS = 30_000;
const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  '__pycache__',
  '$RECYCLE.BIN',
  'System Volume Information',
  'lost+found',
]);

function expandUserPath(input, homedir) {
  let value = String(input ?? '').trim();
  if (!value) return null;
  if (value === '~') value = homedir;
  else if (value.startsWith('~/') || value.startsWith('~\\')) value = join(homedir, value.slice(2));
  return resolve(value);
}

/**
 * Turn profile config / environment into a deduplicated list of absolute
 * music directories. With no explicit configuration, common per-user Music
 * folders that exist on disk are used.
 */
export function normalizeDirectories(config = {}, options = {}) {
  const homedir = options.home ?? os.homedir();
  const env = options.env ?? process.env;
  const configured = config?.directories !== undefined ? config.directories : config?.musicDirs;
  const explicit = configured !== undefined;
  const raw = [];
  const add = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) add(item);
      return;
    }
    if (typeof value !== 'string') return;
    const text = value.trim();
    if (!text) return;
    if (text.includes('\n')) {
      for (const line of text.split(/\r?\n/)) add(line);
      return;
    }
    raw.push(text);
  };
  if (explicit) add(configured);
  if (!explicit && typeof env?.DSH_MUSIC_PLUS_DIRS === 'string' && env.DSH_MUSIC_PLUS_DIRS.trim()) {
    add(env.DSH_MUSIC_PLUS_DIRS.split(delimiter).filter(Boolean));
  }
  if (!explicit && raw.length === 0) {
    const candidates = [
      join(homedir, 'Music'),
      join(homedir, '音乐'),
      join(homedir, 'Music', 'Music'),
    ];
    for (const candidate of candidates) {
      try {
        if (existsSync(candidate) && statSync(candidate).isDirectory()) raw.push(candidate);
      } catch {
        // ignore unreadable candidates
      }
    }
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const expanded = expandUserPath(item, homedir);
    if (!expanded) continue;
    const key = process.platform === 'win32' ? expanded.toLowerCase() : expanded;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(expanded);
  }
  return out;
}

/** Resolve user data directory for transcoded caches. */
export function resolveDataDir(config = {}, options = {}) {
  const homedir = options.home ?? os.homedir();
  const env = options.env ?? process.env;
  const packageDir = options.packageDir ?? process.cwd();
  const configured = typeof config?.dataDir === 'string' ? config.dataDir.trim() : '';
  if (configured) {
    const expanded = expandUserPath(configured, homedir);
    if (expanded) return expanded;
  }
  const fromEnv = typeof env?.DSH_MUSIC_PLUS_DATA_DIR === 'string' ? env.DSH_MUSIC_PLUS_DATA_DIR.trim() : '';
  if (fromEnv) {
    const expanded = expandUserPath(fromEnv, homedir);
    if (expanded) return expanded;
  }
  const dshHome = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : join(homedir, '.dsh');
  return join(dshHome, 'music-plus');
}

export function encodeTrackId(rootIndex, relativePath) {
  const normalized = String(relativePath).replace(/\\/g, '/');
  return Buffer.from(`${rootIndex}:${normalized}`, 'utf8').toString('base64url');
}

/**
 * Decode an opaque track id without touching the filesystem. Returns null for
 * malformed ids, absolute paths, drive-prefixed paths or `..` segments.
 */
export function decodeTrackId(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > 8192) return null;
  let text;
  try {
    text = Buffer.from(id, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const colon = text.indexOf(':');
  if (colon <= 0) return null;
  const rootText = text.slice(0, colon);
  if (!/^\d+$/.test(rootText)) return null;
  const rootIndex = Number(rootText);
  if (!Number.isSafeInteger(rootIndex) || rootIndex < 0) return null;
  const rel = text.slice(colon + 1).replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.includes('\0')) return null;
  const segments = rel.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return { rootIndex, relPath: rel };
}

function isWithin(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../'));
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  async function worker() {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/**
 * Create a library instance. The configured roots stay in their original
 * order because track ids encode the root index.
 *
 * @param {{
 *   directories?: string[],
 *   cacheDir?: string,
 *   env?: NodeJS.ProcessEnv,
 *   cacheTtlMs?: number,
 *   maxTracks?: number,
 * }} [options]
 */
export function createMusicLibrary(options = {}) {
  const roots = (options.directories ?? []).map((dir) => resolve(String(dir)));
  const cacheDir = options.cacheDir ?? join(os.tmpdir(), 'dsh-music-plus-cache');
  const maxTracks = Math.max(1, Math.min(options.maxTracks ?? MAX_SCAN_TRACKS, MAX_SCAN_TRACKS));
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const transcoder = createTranscoder({ cacheDir, env: options.env ?? process.env });

  /** @type {Map<string, {stamp: string, tags: any}>} */
  const metadataCache = new Map();
  let scanCache = null;
  let scanPromise = null;

  async function readMetadataCached(filePath, size, mtimeMs, ext) {
    const stamp = `${size}:${Math.round(mtimeMs)}`;
    const hit = metadataCache.get(filePath);
    if (hit && hit.stamp === stamp) return hit.tags;
    const tags = await readAudioMetadata(filePath, ext);
    if (metadataCache.size > maxTracks * 2) metadataCache.clear();
    metadataCache.set(filePath, { stamp, tags });
    return tags;
  }

  async function walkDirectory(dir, rootIndex, relBase, depth, out, seenFiles) {
    if (out.length >= maxTracks) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    for (const entry of entries) {
      if (out.length >= maxTracks) return;
      const name = entry.name;
      if (!name || name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(name)) continue;
        if (depth < MAX_SCAN_DEPTH) {
          await walkDirectory(join(dir, name), rootIndex, relBase ? `${relBase}/${name}` : name, depth + 1, out, seenFiles);
        }
        continue;
      }
      // Skip symlinks so a link loop cannot escape or hang the scan.
      if (!entry.isFile()) continue;
      const ext = extname(name).slice(1).toLowerCase();
      if (!SUPPORTED_AUDIO_TYPES.has(ext)) continue;
      const absolute = join(dir, name);
      if (seenFiles && seenFiles.has(absolute)) continue;
      let info;
      try {
        info = await stat(absolute);
      } catch {
        continue;
      }
      if (!info.isFile()) continue;
      if (seenFiles) seenFiles.add(absolute);
      out.push({
        rootIndex,
        relPath: relBase ? `${relBase}/${name}` : name,
        absolutePath: absolute,
        ext,
        fileName: name,
        size: info.size,
        mtimeMs: info.mtimeMs,
      });
    }
  }

  async function performScan() {
    const files = [];
    const seenFiles = new Set();
    const rootStatus = new Array(roots.length);
    for (let index = 0; index < roots.length; index += 1) {
      const root = roots[index];
      let realRoot;
      try {
        realRoot = await realpath(root);
        const info = await stat(realRoot);
        if (!info.isDirectory()) throw new Error('not a directory');
      } catch (error) {
        rootStatus[index] = {
          path: root,
          exists: false,
          count: 0,
          error: error && error.code === 'ENOENT' ? 'not found' : (error?.message || 'unavailable'),
        };
        continue;
      }
      const before = files.length;
      await walkDirectory(realRoot, index, '', 0, files, seenFiles);
      rootStatus[index] = { path: root, exists: true, count: files.length - before, error: null };
    }

    const metadata = await mapLimit(files, METADATA_CONCURRENCY, async (file) => {
      try {
        return await readMetadataCached(file.absolutePath, file.size, file.mtimeMs, file.ext);
      } catch {
        return null;
      }
    });

    const tracks = files.map((file, index) => {
      const meta = metadata[index];
      const fallback = {
        title: basename(file.fileName, extname(file.fileName)),
        artist: '',
        album: '',
        track: '',
        genre: '',
      };
      return {
        id: encodeTrackId(file.rootIndex, file.relPath),
        source: 'host',
        title: meta?.title || fallback.title,
        artist: meta?.artist || '',
        album: meta?.album || '',
        track: meta?.track || '',
        genre: meta?.genre || '',
        ext: file.ext,
        fileName: file.fileName,
      };
    });

    const payload = {
      tracks,
      roots: rootStatus,
      scannedAt: new Date().toISOString(),
      total: tracks.length,
    };
    scanCache = { ...payload, expiresAt: Date.now() + cacheTtlMs };
    return payload;
  }

  async function scan() {
    if (!scanPromise) {
      scanPromise = performScan().finally(() => {
        scanPromise = null;
      });
    }
    return scanPromise;
  }

  return {
    roots,
    cacheDir,
    getMaxTracks() {
      return maxTracks;
    },
    transcoder,

    async listTracks({ refresh = false } = {}) {
      if (!refresh && scanCache && scanCache.expiresAt > Date.now()) {
        const { expiresAt: _expiresAt, ...payload } = scanCache;
        return payload;
      }
      return scan();
    },

    /**
     * Add a user-picked music folder as a new scan root. Existing roots keep
     * their indices so track ids already handed to clients stay valid.
     */
    async addDirectory(input) {
      const expanded = expandUserPath(input, os.homedir());
      if (!expanded) throw new Error('invalid directory path');
      let real;
      try {
        real = await realpath(expanded);
        const info = await stat(real);
        if (!info.isDirectory()) throw new Error('not a directory');
      } catch (error) {
        throw new Error(error && error.message ? `not a readable directory: ${error.message}` : 'not a readable directory');
      }
      const fold = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
      const key = fold(expanded);
      for (const root of roots) {
        if (fold(root) === key) return { added: false, directories: roots.slice() };
        // A subfolder of an existing root is already covered by that scan.
        if (isWithin(root, expanded)) return { added: false, directories: roots.slice() };
      }
      roots.push(expanded);
      scanCache = null;
      metadataCache.clear();
      return { added: true, directories: roots.slice() };
    },

    async getFeatures() {
      return { transcode: await transcoder.isAvailable() };
    },

    /**
     * Resolve a track id to an allowed audio file inside a configured root.
     * Rejects traversal and symlink escapes via canonical path comparison.
     */
    async resolveTrack(id) {
      const decoded = decodeTrackId(id);
      if (!decoded) return null;
      const root = roots[decoded.rootIndex];
      if (!root) return null;
      let realRoot;
      try {
        realRoot = await realpath(root);
      } catch {
        return null;
      }
      const candidate = resolve(realRoot, decoded.relPath);
      if (!isWithin(realRoot, candidate)) return null;
      let realFile;
      try {
        realFile = await realpath(candidate);
      } catch {
        return null;
      }
      if (!isWithin(realRoot, realFile)) return null;
      const ext = extname(realFile).slice(1).toLowerCase();
      const mime = SUPPORTED_AUDIO_TYPES.get(ext);
      if (!mime) return null;
      let info;
      try {
        info = await stat(realFile);
      } catch {
        return null;
      }
      if (!info.isFile()) return null;
      return { path: realFile, size: info.size, mtimeMs: info.mtimeMs, ext, mime, transcoded: false };
    },

    async resolveStream(id, { transcode = false } = {}) {
      const source = await this.resolveTrack(id);
      if (!source) return null;
      if (!transcode) return source;
      if (source.transcoded) return source;
      return transcoder.ensureMp3Cache(source);
    },
  };
}
