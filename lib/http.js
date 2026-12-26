/**
 * HTTP routes for the host half. DSH's web server applies the profile's
 * connection authentication and same-origin checks to named routes (default
 * auth policy is `required`); the client talks to these routes with the
 * browser's same-origin credentials.
 */
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

export const API_PREFIX = '/api/dsh-music-plus';

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    ...securityHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    ...securityHeaders(),
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(body.length),
    ...extraHeaders,
  });
  res.end(body);
}

function methodNotAllowed(res, allow) {
  sendText(res, 405, 'Method Not Allowed', { Allow: allow });
}

const MAX_JSON_BODY_BYTES = 16 * 1024;

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON_BODY_BYTES) throw new Error('request body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function parseRange(header, size) {
  if (typeof header !== 'string' || !header.startsWith('bytes=')) return null;
  if (!Number.isFinite(size) || size <= 0) return 'invalid';
  const spec = header.slice(6).split(',')[0].trim();
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return 'invalid';
  const [, startText, endText] = match;
  let start;
  let end;
  if (startText === '') {
    if (endText === '') return 'invalid';
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText === '' ? size - 1 : Number(endText);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
      return 'invalid';
    }
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

function parseBooleanQuery(url, name) {
  const value = url.searchParams.get(name);
  return value === '1' || value === 'true';
}

async function serveStream(req, res, url, library) {
  const method = (req.method || 'GET').toUpperCase();
  const id = url.searchParams.get('id') || '';
  const transcode = parseBooleanQuery(url, 'transcode');
  let file;
  try {
    file = await library.resolveStream(id, { transcode });
  } catch (error) {
    if (error && error.code === 'FFMPEG_UNAVAILABLE') {
      sendJson(res, 501, {
        ok: false,
        error: 'ffmpeg_unavailable',
        message: 'Transcoding requires ffmpeg on the host (set DSH_FFMPEG_PATH or install ffmpeg).',
      });
      return;
    }
    sendJson(res, 500, {
      ok: false,
      error: 'transcode_failed',
      message: error && error.message ? error.message : String(error),
    });
    return;
  }
  if (!file) {
    sendJson(res, 404, { ok: false, error: 'track_not_found' });
    return;
  }

  const size = file.size;
  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') {
    res.writeHead(416, {
      'Cache-Control': 'no-store',
      ...securityHeaders(),
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes */${size}`,
      'Content-Type': 'text/plain; charset=utf-8',
    });
    res.end();
    return;
  }

  const start = range ? range.start : 0;
  const end = range ? range.end : Math.max(0, size - 1);
  const length = size > 0 ? end - start + 1 : 0;
  const headers = {
    ...securityHeaders(),
    'Content-Type': file.mime,
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=60',
    ...(file.transcoded ? { 'X-DSH-Music-Transcoded': '1' } : {}),
  };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (method === 'HEAD' || length === 0) {
    res.end();
    return;
  }
  const stream = createReadStream(file.path, { start, end });
  try {
    await pipeline(stream, res);
  } catch {
    // The client closing a stream (seeking, changing tracks) lands here; it
    // is expected and must not be reported as an internal error.
    if (!res.destroyed) res.destroy();
  }
}

/**
 * Build the host request handler.
 *
 * @param {ReturnType<import('./library.js').createMusicLibrary>} library
 * @param {{ onDirectoriesChanged?: (directories: string[]) => void | Promise<void> }} [options]
 */
export function createMusicHandler(library, options = {}) {
  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { ok: false, error: 'bad_request' });
      return;
    }
    const pathname = url.pathname;
    if (pathname !== API_PREFIX && !pathname.startsWith(`${API_PREFIX}/`)) {
      sendJson(res, 404, { ok: false, error: 'not_found' });
      return;
    }
    const sub = (`${pathname.slice(API_PREFIX.length)}/`).replace(/\/+$/, '') || '/';
    const method = (req.method || 'GET').toUpperCase();

    try {
      if (sub === '/health' || sub === '/') {
        if (method !== 'GET' && method !== 'HEAD') {
          methodNotAllowed(res, 'GET, HEAD');
          return;
        }
        const features = await library.getFeatures();
        sendJson(res, 200, {
          ok: true,
          name: 'dsh-music-plus',
          features,
        });
        return;
      }

      if (sub === '/tracks') {
        if (method !== 'GET' && method !== 'HEAD') {
          methodNotAllowed(res, 'GET, HEAD');
          return;
        }
        const refresh = parseBooleanQuery(url, 'refresh');
        const [payload, features] = await Promise.all([
          library.listTracks({ refresh }),
          library.getFeatures(),
        ]);
        sendJson(res, 200, {
          ok: true,
          ...payload,
          features,
        });
        return;
      }

      if (sub === '/stream') {
        if (method !== 'GET' && method !== 'HEAD') {
          methodNotAllowed(res, 'GET, HEAD');
          return;
        }
        await serveStream(req, res, url, library);
        return;
      }

      if (sub === '/library-directory') {
        if (method !== 'POST') {
          methodNotAllowed(res, 'POST');
          return;
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, {
            ok: false,
            error: 'bad_request',
            message: error && error.message ? error.message : String(error),
          });
          return;
        }
        const requested = typeof body?.path === 'string' ? body.path.trim() : '';
        if (!requested) {
          sendJson(res, 400, { ok: false, error: 'bad_request', message: 'path is required' });
          return;
        }
        let result;
        try {
          result = await library.addDirectory(requested);
        } catch (error) {
          sendJson(res, 400, {
            ok: false,
            error: 'invalid_directory',
            message: error && error.message ? error.message : String(error),
          });
          return;
        }
        if (typeof options.onDirectoriesChanged === 'function') {
          try {
            await options.onDirectoriesChanged(result.directories.slice());
          } catch {
            // Persisting is best-effort; the folder is still usable this session.
          }
        }
        sendJson(res, 200, {
          ok: true,
          added: result.added === true,
          directories: result.directories,
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (error) {
      if (!res.headersSent && !res.writableEnded) {
        sendJson(res, 500, {
          ok: false,
          error: 'internal_error',
          message: error && error.message ? error.message : String(error),
        });
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  }
  return handle;
}
