/**
 * Optional ffmpeg-based transcode support.
 *
 * Browsers (Chromium/Electron included) cannot decode WMA, and raw ADTS AAC
 * support varies. When ffmpeg is available on the host we convert such files
 * once into a cached MP3 and stream the cache with Range support, so seeking
 * and replay both work. Without ffmpeg the plugin still serves the original
 * file; the client explains why WMA cannot be played.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';

const FFMPEG_PROBE_TIMEOUT_MS = 3000;
const FFMPEG_TRANSCODE_TIMEOUT_MS = 5 * 60 * 1000;

/** Run one child process without a shell; every ffmpeg invocation goes through here. */
function spawnFfmpeg(command, args, options) {
  return spawn(command, args, { shell: false, windowsHide: true, ...options });
}

/** Accept only an absolute path whose file name is ffmpeg or ffmpeg.exe. */
function isAllowedFfmpegCommand(command) {
  if (typeof command !== 'string') return false;
  const trimmed = command.trim();
  if (!trimmed || !isAbsolute(trimmed)) return false;
  const name = basename(trimmed).toLowerCase();
  return name === 'ffmpeg' || name === 'ffmpeg.exe';
}

function runProbe(command, env) {
  return new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok && child) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), FFMPEG_PROBE_TIMEOUT_MS);
    try {
      child = spawnFfmpeg(command, ['-version'], {
        stdio: ['ignore', 'ignore', 'ignore'],
        ...(env ? { env } : {}),
      });
    } catch {
      finish(false);
      return;
    }
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

/**
 * Locate a usable ffmpeg binary. `DSH_FFMPEG_PATH` (an absolute path whose
 * file name is `ffmpeg` / `ffmpeg.exe`) is checked first, then `ffmpeg` on PATH.
 *
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {Promise<string|null>}
 */
export async function detectFfmpeg({ env = process.env } = {}) {
  const candidates = [];
  const configured = typeof env?.DSH_FFMPEG_PATH === 'string' ? env.DSH_FFMPEG_PATH.trim() : '';
  if (configured && isAllowedFfmpegCommand(configured)) candidates.push(configured);
  candidates.push('ffmpeg');
  for (const candidate of candidates) {
    if (await runProbe(candidate, env)) return candidate;
  }
  return null;
}

function ffmpegError(stderr, code) {
  const detail = String(stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
  const error = new Error(detail || `ffmpeg exited with code ${code}`);
  error.code = 'FFMPEG_FAILED';
  return error;
}

async function fileExistsWithSize(path) {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0 ? info.size : 0;
  } catch {
    return 0;
  }
}

/**
 * Create a transcoder bound to one cache directory.
 *
 * @param {{ cacheDir: string, env?: NodeJS.ProcessEnv }} options
 */
export function createTranscoder({ cacheDir, env = process.env }) {
  let ffmpegPromise = null;
  const inFlight = new Map();

  function ffmpegPath() {
    if (!ffmpegPromise) ffmpegPromise = detectFfmpeg({ env });
    return ffmpegPromise;
  }

  async function transcodeToMp3(sourcePath, cacheKey) {
    const ffmpeg = await ffmpegPath();
    if (!ffmpeg) {
      const error = new Error('ffmpeg is not available on the host');
      error.code = 'FFMPEG_UNAVAILABLE';
      throw error;
    }
    await mkdir(cacheDir, { recursive: true });
    const outputPath = join(cacheDir, `${cacheKey}.mp3`);
    const existingSize = await fileExistsWithSize(outputPath);
    if (existingSize > 0) {
      return { path: outputPath, size: existingSize, mime: 'audio/mpeg', ext: 'mp3', transcoded: true };
    }
    if (inFlight.has(outputPath)) return inFlight.get(outputPath);

    const work = (async () => {
      const tempPath = `${outputPath}.${randomUUID()}.tmp`;
      try {
        await new Promise((resolve, reject) => {
          let stderr = '';
          let settled = false;
          const child = spawnFfmpeg(ffmpeg, [
            '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
            '-i', sourcePath,
            '-vn', '-map_metadata', '-1',
            '-c:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3',
            tempPath,
          ], { stdio: ['ignore', 'ignore', 'pipe'] });
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
              child.kill();
            } catch {
              // ignore
            }
            reject(ffmpegError('ffmpeg timed out while transcoding', -1));
          }, FFMPEG_TRANSCODE_TIMEOUT_MS);
          child.stderr.setEncoding('utf8');
          child.stderr.on('data', (chunk) => {
            stderr = (stderr + chunk).slice(-4000);
          });
          child.on('error', (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
          });
          child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (code === 0) resolve();
            else reject(ffmpegError(stderr, code));
          });
        });
        await rename(tempPath, outputPath);
        const size = await fileExistsWithSize(outputPath);
        if (size <= 0) {
          const error = new Error('ffmpeg produced an empty output file');
          error.code = 'FFMPEG_FAILED';
          throw error;
        }
        return { path: outputPath, size, mime: 'audio/mpeg', ext: 'mp3', transcoded: true };
      } catch (error) {
        try {
          await rm(tempPath, { force: true });
        } catch {
          // ignore cleanup failures
        }
        throw error;
      } finally {
        inFlight.delete(outputPath);
      }
    })();
    inFlight.set(outputPath, work);
    return work;
  }

  return {
    ffmpegPath,
    async isAvailable() {
      return (await ffmpegPath()) !== null;
    },
    /**
     * @param {{ path: string, size: number, mtimeMs?: number }} source
     * @returns {Promise<{path:string,size:number,mime:string,ext:string,transcoded:boolean}>}
     */
    async ensureMp3Cache(source) {
      const key = createHash('sha256')
        .update(`${source.path}|${source.size}|${Math.round(source.mtimeMs ?? 0)}`)
        .digest('hex')
        .slice(0, 40);
      return transcodeToMp3(source.path, key);
    },
  };
}
