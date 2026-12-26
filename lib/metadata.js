/**
 * Dependency-free audio tag reader.
 *
 * Reads enough of MP3 (ID3v2), FLAC / OGG / Opus (Vorbis comments), M4A (MP4
 * atoms), WAV (RIFF INFO) and WMA (ASF Content Description) to give the
 * player a useful title / artist / album without pulling in a metadata
 * library. Every parser is best-effort: malformed tags never throw out of
 * readAudioMetadata and callers always fall back to the file name.
 */
import { open } from 'node:fs/promises';
import { basename, extname } from 'node:path';

const MAX_TAG_BYTES = 4 * 1024 * 1024;
const MAX_OGG_SCAN_BYTES = 1024 * 1024;
const MAX_MP4_MOOV_BYTES = 16 * 1024 * 1024;

function cleanText(value) {
  if (typeof value !== 'string') return '';
  // Tags sometimes carry NUL separators (multiple values) and stray control
  // characters; collapse them into readable single-line text.
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/\u0000+/g, ' ').replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  return cleaned.replace(/\s+/g, ' ').trim();
}

function firstText(value) {
  if (typeof value !== 'string') return '';
  const cut = value.indexOf('\u0000');
  return cleanText(cut >= 0 ? value.slice(0, cut) : value);
}

function normalizeTrack(value) {
  const text = cleanText(String(value ?? ''));
  const match = /^(\d{1,3})/.exec(text);
  if (!match) return '';
  const num = Number(match[1]);
  return Number.isInteger(num) && num > 0 && num < 10000 ? String(num) : '';
}

/** Fallback metadata derived from a filename such as "01. Artist - Title.mp3". */
export function parseFilenameTags(fileName) {
  const raw = String(fileName ?? '').trim();
  const ext = extname(raw);
  let base = ext ? raw.slice(0, -ext.length) : raw;
  let track = '';
  const trackMatch = /^\s*(\d{1,3})\s*[.\-_\u3001]\s*(.+)$/.exec(base);
  if (trackMatch) {
    track = normalizeTrack(trackMatch[1]);
    base = trackMatch[2].trim();
  }
  let artist = '';
  let title = base.trim();
  const sep = title.indexOf(' - ');
  if (sep > 0) {
    artist = title.slice(0, sep).trim();
    title = title.slice(sep + 3).trim();
  }
  if (!title) title = raw;
  return { title, artist, album: '', track, genre: '' };
}

function syncsafe(buf, offset) {
  return ((buf[offset] & 0x7f) << 21)
    | ((buf[offset + 1] & 0x7f) << 14)
    | ((buf[offset + 2] & 0x7f) << 7)
    | (buf[offset + 3] & 0x7f);
}

function swap16Pairs(buffer) {
  const length = buffer.length - (buffer.length % 2);
  const out = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i += 2) {
    out[i] = buffer[i + 1];
    out[i + 1] = buffer[i];
  }
  return out;
}

function decodeUtf16(buffer, bigEndian) {
  if (buffer.length < 2) return '';
  if (bigEndian) return swap16Pairs(buffer).toString('utf16le');
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return swap16Pairs(buffer.subarray(2)).toString('utf16le');
  return buffer.toString('utf16le');
}

function decodeId3Text(payload) {
  if (!payload || payload.length < 2) return '';
  const encoding = payload[0];
  const body = payload.subarray(1);
  switch (encoding) {
    case 0:
      return firstText(body.toString('latin1'));
    case 1:
      return firstText(decodeUtf16(body, false));
    case 2:
      return firstText(decodeUtf16(body, true));
    case 3:
      return firstText(body.toString('utf8'));
    default:
      // Some broken encoders put ASCII tags under an unknown encoding byte.
      return firstText(body.toString('latin1'));
  }
}

function assignId3Frame(tags, id, payload) {
  let key = '';
  if (id === 'TIT2' || id === 'TT2') key = 'title';
  else if (id === 'TPE1' || id === 'TP1') key = 'artist';
  else if (id === 'TALB' || id === 'TAL') key = 'album';
  else if (id === 'TRCK' || id === 'TRK') key = 'track';
  else if (id === 'TCON' || id === 'TCO') key = 'genre';
  if (!key) return;
  const text = decodeId3Text(payload);
  if (!text) return;
  if (key === 'track') {
    const track = normalizeTrack(text);
    if (track && !tags.track) tags.track = track;
  } else if (!tags[key]) {
    tags[key] = text;
  }
}

async function readId3v2(fh, fileSize) {
  if (fileSize < 10) return null;
  const head = Buffer.alloc(10);
  const { bytesRead } = await fh.read(head, 0, 10, 0);
  if (bytesRead < 10) return null;
  if (head.toString('latin1', 0, 3) !== 'ID3') return null;
  const version = head[3];
  if (version < 2 || version > 4) return null;
  const flags = head[5];
  const tagSize = syncsafe(head, 6);
  if (tagSize <= 0 || tagSize > MAX_TAG_BYTES) return null;
  const available = Math.min(tagSize, Math.max(0, fileSize - 10));
  if (available <= 0) return null;
  const tag = Buffer.alloc(available);
  const read = await fh.read(tag, 0, available, 10);
  const tagEnd = Math.min(tag.length, read.bytesRead);
  const tags = {};
  let offset = 0;

  if (version === 2) {
    // ID3v2.2: 3-byte frame ids and 3-byte big-endian sizes. No frame flags.
    if (flags & 0x40) return null; // whole-tag compression is obsolete
    while (offset + 6 <= tagEnd) {
      const id = tag.toString('latin1', offset, offset + 3);
      if (!/^[A-Z0-9]{3}$/.test(id)) break;
      const frameSize = (tag[offset + 3] << 16) | (tag[offset + 4] << 8) | tag[offset + 5];
      if (frameSize <= 0 || offset + 6 + frameSize > tagEnd) break;
      assignId3Frame(tags, id, tag.subarray(offset + 6, offset + 6 + frameSize));
      offset += 6 + frameSize;
    }
    return Object.keys(tags).length > 0 ? tags : null;
  }

  // ID3v2.3 / v2.4 extended header.
  if (flags & 0x40) {
    if (offset + 4 > tagEnd) return null;
    if (version === 3) {
      const extSize = tag.readUInt32BE(offset);
      if (extSize < 0 || offset + 4 + extSize > tagEnd) return null;
      offset += 4 + extSize;
    } else {
      const extSize = syncsafe(tag, offset);
      if (extSize < 4 || offset + extSize > tagEnd) return null;
      offset += extSize;
    }
  }

  while (offset + 10 <= tagEnd) {
    const id = tag.toString('latin1', offset, offset + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const rawSize = tag.readUInt32BE(offset + 4);
    let frameSize = version === 4 ? syncsafe(tag, offset + 4) : rawSize;
    if (version === 4 && (frameSize <= 0 || offset + 10 + frameSize > tagEnd)) {
      // Several taggers write plain big-endian sizes into v2.4 frames.
      if (rawSize > 0 && offset + 10 + rawSize <= tagEnd) frameSize = rawSize;
    }
    if (frameSize <= 0 || offset + 10 + frameSize > tagEnd) break;
    const formatFlags = tag[offset + 9];
    const compressed = version === 3 ? (formatFlags & 0x80) !== 0 : (formatFlags & 0x08) !== 0;
    const encrypted = version === 3 ? (formatFlags & 0x40) !== 0 : (formatFlags & 0x04) !== 0;
    if (!compressed && !encrypted) {
      assignId3Frame(tags, id, tag.subarray(offset + 10, offset + 10 + frameSize));
    }
    offset += 10 + frameSize;
  }
  return Object.keys(tags).length > 0 ? tags : null;
}

function parseVorbisComment(data, offset = 0) {
  const tags = {};
  let pos = offset;
  if (pos + 4 > data.length) return tags;
  const vendorLength = data.readUInt32LE(pos);
  pos += 4;
  if (vendorLength > data.length - pos) return tags;
  pos += vendorLength;
  if (pos + 4 > data.length) return tags;
  const count = data.readUInt32LE(pos);
  pos += 4;
  const limit = Math.min(count, 4096);
  for (let i = 0; i < limit; i += 1) {
    if (pos + 4 > data.length) break;
    const length = data.readUInt32LE(pos);
    pos += 4;
    if (length <= 0 || length > data.length - pos) break;
    const entry = data.toString('utf8', pos, pos + length);
    pos += length;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const key = entry.slice(0, eq).trim().toUpperCase();
    const value = cleanText(entry.slice(eq + 1));
    if (!value) continue;
    if (key === 'TITLE' && !tags.title) tags.title = value;
    else if (key === 'ARTIST' && !tags.artist) tags.artist = value;
    else if (key === 'ALBUM' && !tags.album) tags.album = value;
    else if (key === 'TRACKNUMBER' && !tags.track) {
      const track = normalizeTrack(value);
      if (track) tags.track = track;
    } else if (key === 'GENRE' && !tags.genre) tags.genre = value;
  }
  return tags;
}

async function readFlac(fh, fileSize) {
  if (fileSize < 8) return null;
  const magic = Buffer.alloc(4);
  const first = await fh.read(magic, 0, 4, 0);
  if (first.bytesRead < 4 || magic.toString('latin1') !== 'fLaC') return null;
  const tags = {};
  let pos = 4;
  for (let block = 0; block < 128 && pos + 4 <= fileSize; block += 1) {
    const header = Buffer.alloc(4);
    const read = await fh.read(header, 0, 4, pos);
    if (read.bytesRead < 4) break;
    const last = (header[0] & 0x80) !== 0;
    const type = header[0] & 0x7f;
    const length = (header[1] << 16) | (header[2] << 8) | header[3];
    pos += 4;
    if (length < 0 || pos + length > fileSize) break;
    if (type === 4 && length > 0) {
      const size = Math.min(length, MAX_TAG_BYTES);
      const data = Buffer.alloc(size);
      await fh.read(data, 0, size, pos);
      Object.assign(tags, parseVorbisComment(data, 0));
    }
    pos += length;
    if (last) break;
  }
  return Object.keys(tags).length > 0 ? tags : null;
}

async function readOgg(fh, fileSize) {
  const readSize = Math.min(fileSize, MAX_OGG_SCAN_BYTES);
  if (readSize < 16) return null;
  const data = Buffer.alloc(readSize);
  await fh.read(data, 0, readSize, 0);
  const tags = {};
  const opus = data.indexOf('OpusTags', 0, 'latin1');
  if (opus >= 0) {
    Object.assign(tags, parseVorbisComment(data, opus + 8));
  } else {
    const vorbis = data.indexOf(Buffer.from([0x03, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73]), 0);
    if (vorbis >= 0) Object.assign(tags, parseVorbisComment(data, vorbis + 7));
  }
  return Object.keys(tags).length > 0 ? tags : null;
}

function readBoxHeader(buffer, pos, end) {
  if (pos + 8 > end) return null;
  let size = buffer.readUInt32BE(pos);
  const type = buffer.toString('latin1', pos + 4, pos + 8);
  let headerSize = 8;
  if (size === 1) {
    if (pos + 16 > end) return null;
    const hi = buffer.readUInt32BE(pos + 8);
    const lo = buffer.readUInt32BE(pos + 12);
    size = hi * 0x100000000 + lo;
    headerSize = 16;
  } else if (size === 0) {
    size = end - pos;
  }
  if (size < headerSize || pos + size > end) return null;
  return { type, size, headerSize, start: pos, contentStart: pos + headerSize, end: pos + size };
}

function childBoxes(buffer, start, end) {
  const boxes = [];
  let pos = start;
  while (pos + 8 <= end) {
    const box = readBoxHeader(buffer, pos, end);
    if (!box) break;
    boxes.push(box);
    pos = box.end;
  }
  return boxes;
}

function findIlst(buffer, start, end, depth = 0) {
  if (depth > 6) return null;
  for (const box of childBoxes(buffer, start, end)) {
    if (box.type === 'ilst') return box;
    if (box.type === 'meta') {
      const nested = findIlst(buffer, box.contentStart + 4, box.end, depth + 1);
      if (nested) return nested;
    } else if (box.type === 'udta' || box.type === 'trak' || box.type === 'mdia') {
      const nested = findIlst(buffer, box.contentStart, box.end, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

async function readMp4(fh, fileSize) {
  let pos = 0;
  let moov = null;
  for (let box = 0; box < 10000 && pos + 8 <= fileSize; box += 1) {
    const header = Buffer.alloc(16);
    const read = await fh.read(header, 0, 16, pos);
    if (read.bytesRead < 8) break;
    let size = header.readUInt32BE(0);
    const type = header.toString('latin1', 4, 8);
    let headerSize = 8;
    if (size === 1) {
      if (read.bytesRead < 16) break;
      size = header.readUInt32BE(8) * 0x100000000 + header.readUInt32BE(12);
      headerSize = 16;
    } else if (size === 0) {
      size = fileSize - pos;
    }
    if (size < headerSize || pos + size > fileSize) break;
    if (type === 'moov') {
      moov = { start: pos + headerSize, size: size - headerSize };
      break;
    }
    pos += size;
  }
  if (!moov || moov.size <= 0 || moov.size > MAX_MP4_MOOV_BYTES) return null;
  const data = Buffer.alloc(moov.size);
  await fh.read(data, 0, moov.size, moov.start);
  const ilst = findIlst(data, 0, data.length, 0);
  if (!ilst) return null;
  const tags = {};
  for (const item of childBoxes(data, ilst.contentStart, ilst.end)) {
    const name = item.type;
    const dataBox = childBoxes(data, item.contentStart, item.end).find((box) => box.type === 'data');
    if (!dataBox) continue;
    const payload = data.subarray(dataBox.contentStart + 8, dataBox.end);
    if (name === 'trkn') {
      if (payload.length >= 4 && !tags.track) {
        const num = payload.readUInt16BE(2);
        if (num > 0 && num < 10000) tags.track = String(num);
      }
      continue;
    }
    const text = cleanText(payload.toString('utf8'));
    if (!text) continue;
    if ((name === '©nam' || name === '©NAM') && !tags.title) tags.title = text;
    else if ((name === '©ART' || name === '©art') && !tags.artist) tags.artist = text;
    else if ((name === '©alb' || name === '©ALB') && !tags.album) tags.album = text;
    else if ((name === '©gen' || name === '©GEN') && !tags.genre) tags.genre = text;
  }
  return Object.keys(tags).length > 0 ? tags : null;
}

async function readWav(fh, fileSize) {
  const readSize = Math.min(fileSize, 512 * 1024);
  if (readSize < 12) return null;
  const data = Buffer.alloc(readSize);
  await fh.read(data, 0, readSize, 0);
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WAVE') return null;
  const tags = {};
  let pos = 12;
  while (pos + 8 <= data.length) {
    const id = data.toString('latin1', pos, pos + 4);
    const length = data.readUInt32LE(pos + 4);
    const contentStart = pos + 8;
    if (length < 0 || contentStart + length > data.length) break;
    if (id === 'LIST' && length >= 4 && data.toString('latin1', contentStart, contentStart + 4) === 'INFO') {
      let p = contentStart + 4;
      const end = contentStart + length;
      while (p + 8 <= end) {
        const subId = data.toString('latin1', p, p + 4);
        const subLength = data.readUInt32LE(p + 4);
        const start = p + 8;
        if (subLength < 0 || start + subLength > end) break;
        const text = cleanText(data.toString('latin1', start, start + subLength));
        if (text) {
          if (subId === 'INAM' && !tags.title) tags.title = text;
          else if (subId === 'IART' && !tags.artist) tags.artist = text;
          else if (subId === 'IPRD' && !tags.album) tags.album = text;
          else if (subId === 'IGNR' && !tags.genre) tags.genre = text;
          else if (subId === 'ITRK' && !tags.track) {
            const track = normalizeTrack(text);
            if (track) tags.track = track;
          }
        }
        p = start + subLength + (subLength % 2);
      }
    }
    pos = contentStart + length + (length % 2);
    if (length === 0) break;
  }
  return Object.keys(tags).length > 0 ? tags : null;
}

// ASF header GUID for the Content Description Object (title / author / ...).
const ASF_CONTENT_DESCRIPTION = Buffer.from('3326b2758e66cf11a6d900aa0062ce6c', 'hex');

async function readAsf(fh, fileSize) {
  const readSize = Math.min(fileSize, 64 * 1024);
  if (readSize < 16) return null;
  const data = Buffer.alloc(readSize);
  await fh.read(data, 0, readSize, 0);
  const at = data.indexOf(ASF_CONTENT_DESCRIPTION, 0);
  if (at < 0) return null;
  let pos = at + 16 + 8; // GUID + object size (64-bit LE)
  if (pos + 10 > data.length) return null;
  const lengths = [];
  for (let i = 0; i < 5; i += 1) {
    lengths.push(data.readUInt16LE(pos));
    pos += 2;
  }
  const tags = {};
  const keys = ['title', 'artist', null, null, null];
  for (let i = 0; i < keys.length; i += 1) {
    const length = lengths[i];
    if (length <= 0 || pos + length > data.length) {
      pos += Math.max(0, length);
      continue;
    }
    const text = cleanText(decodeUtf16(data.subarray(pos, pos + length), false));
    if (keys[i] && text && !tags[keys[i]]) tags[keys[i]] = text;
    pos += length;
  }
  return Object.keys(tags).length > 0 ? tags : null;
}

/**
 * Read best-effort metadata for an audio file and merge it with filename
 * fallbacks. Never throws for malformed tags or unsupported files.
 *
 * @param {string} filePath
 * @param {string} [ext] Lowercase extension without dot.
 * @returns {Promise<{title:string,artist:string,album:string,track:string,genre:string}>}
 */
export async function readAudioMetadata(filePath, ext) {
  const fileName = basename(filePath);
  const extension = String(ext || extname(fileName).slice(1) || '').toLowerCase();
  const fallback = parseFilenameTags(fileName);
  let tags = null;
  let fh = null;
  try {
    fh = await open(filePath, 'r');
    const info = await fh.stat();
    if (extension === 'mp3') {
      tags = await readId3v2(fh, info.size);
    } else if (extension === 'flac') {
      tags = await readFlac(fh, info.size);
    } else if (extension === 'ogg' || extension === 'oga' || extension === 'opus') {
      tags = await readOgg(fh, info.size);
    } else if (extension === 'm4a' || extension === 'm4b' || extension === 'mp4') {
      tags = await readMp4(fh, info.size);
    } else if (extension === 'wav') {
      tags = await readWav(fh, info.size);
    } else if (extension === 'wma' || extension === 'asf') {
      tags = await readAsf(fh, info.size);
    } else if (extension === 'aac') {
      tags = await readId3v2(fh, info.size);
    }
  } catch {
    tags = null;
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // ignore close failures
      }
    }
  }
  const pick = (key) => cleanText(tags?.[key] ?? '');
  return {
    title: pick('title') || fallback.title,
    artist: pick('artist') || fallback.artist,
    album: pick('album') || fallback.album,
    track: normalizeTrack(tags?.track) || fallback.track,
    genre: pick('genre') || fallback.genre,
  };
}
