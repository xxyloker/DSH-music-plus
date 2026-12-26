/**
 * dsh-music-plus — host half.
 *
 * Scans configured local music folders (defaults to an existing ~/Music or
 * ~/音乐), parses basic tags without third-party dependencies and exposes a
 * small authenticated HTTP API under /api/dsh-music-plus for the client
 * half. WMA / raw AAC can be transcoded to cached MP3 when ffmpeg is
 * available on the host.
 *
 * The webServer service is optional so the plugin still loads in profiles
 * without a browser UI.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMusicHandler, API_PREFIX } from './lib/http.js';
import { createMusicLibrary, normalizeDirectories, resolveDataDir } from './lib/library.js';

export const name = 'dsh-music-plus';

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url));
const DIRECTORIES_FILE = 'directories.json';

/** Read music folders chosen through the browser's directory picker. */
export function loadStoredDirectories(dataDir) {
  try {
    const raw = readFileSync(join(dataDir, DIRECTORIES_FILE), 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.directories) ? parsed.directories : []);
    return list.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
  } catch {
    return [];
  }
}

/** Persist the active music folders (best-effort). */
export function saveStoredDirectories(dataDir, directories) {
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, DIRECTORIES_FILE), JSON.stringify({ directories }, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ directories?: string|string[], musicDirs?: string|string[], dataDir?: string }} [config]
 */
export function apply(ctx, config = {}) {
  const dataDir = resolveDataDir(config, {
    env: process.env,
    packageDir: PACKAGE_DIR,
  });
  const stored = loadStoredDirectories(dataDir);
  const directories = stored.length > 0
    ? stored
    : normalizeDirectories(config, {
      env: process.env,
    });
  const library = createMusicLibrary({
    directories,
    cacheDir: join(dataDir, 'cache'),
    env: process.env,
  });

  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (webCtx) => {
        const handler = createMusicHandler(library, {
          onDirectoriesChanged: (nextDirectories) => {
            saveStoredDirectories(dataDir, nextDirectories);
          },
        });
        webCtx.effect(
          () => webCtx.webServer.register({
            kind: 'prefix',
            path: API_PREFIX,
            handler,
          }),
          'dsh-music-plus: HTTP routes',
        );
      });
    }
  } catch (error) {
    // Without a web server the browser half has no host library, but the
    // client still plays local files picked from disk.
    if (typeof ctx.logger === 'function') {
      try {
        ctx.logger('dsh-music-plus').warn?.('webServer unavailable; host library routes are disabled', error);
      } catch {
        // logging is optional
      }
    }
  }
}
