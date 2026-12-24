import { StringDecoder } from 'node:string_decoder';
import { HttpError, publicUrl } from './input.mjs';
import { requestPublic } from './network.mjs';
import { stableId } from './store.mjs';
import { createFeedReader, FEED_CHUNK_CHARS, MAX_FEED_BYTES } from './feed-stream.mjs';
const array = value => value == null ? [] : Array.isArray(value) ? value : [value];
const text = value => typeof value === 'string' || typeof value === 'number' ? String(value) : value && typeof value === 'object' ? text(value['#text']) : '';
const local = (node, name) => node && typeof node === 'object' ? node[name] ?? Object.entries(node).find(([key]) => key.endsWith(`:${name}`))?.[1] : undefined;

export function plainText(value, max = 24_000) {
  return text(value).slice(0, max * 4)
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, code) => {
      const point = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[entity])
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

function optionalUrl(value, base) {
  const candidate = text(value);
  if (!candidate) return '';
  try { return publicUrl(candidate, base).href; } catch { return ''; }
}

function imageOf(node, base) {
  return optionalUrl(node?.['itunes:image']?.['@_href'] || node?.image?.url || node?.['media:thumbnail']?.['@_url'] || node?.logo || node?.icon, base);
}

export function durationSeconds(value) {
  const raw = text(value).trim();
  if (!/^\d+(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(raw)) return 0;
  const seconds = raw.split(':').reduce((result, part) => result * 60 + Number(part), 0);
  return Number.isFinite(seconds) && seconds <= 31_536_000 ? seconds : 0;
}

function enclosureOf(node, base) {
  const candidates = [
    ...array(local(node, 'enclosure')).map(item => ({ url: item?.['@_url'], type: item?.['@_type'] })),
    ...array(local(node, 'link')).filter(item => item?.['@_rel'] === 'enclosure').map(item => ({ url: item['@_href'], type: item['@_type'] })),
    ...array(node['media:content']).filter(item => item?.['@_medium'] === 'audio' || /^audio\//i.test(item?.['@_type'] || '')).map(item => ({ url: item['@_url'], type: item['@_type'] })),
  ];
  for (const candidate of candidates) {
    const audio = optionalUrl(candidate.url, base);
    if (!audio) continue;
    const type = text(candidate.type).toLowerCase().split(';')[0].trim();
    if (/^audio\/[a-z0-9.+-]+$/.test(type) || type === 'application/ogg') return { audio, audioType: type };
    if ((!type || type === 'application/octet-stream') && /\.(?:mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i.test(new URL(audio).pathname)) return { audio, audioType: type || 'audio/mpeg' };
  }
  return null;
}

function feedError(message, code) {
  const error = new HttpError(502, message);
  error.code = code;
  return error;
}

function normalization(sourceUrl, documentUrl, sampleLimit = Infinity) {
  const source = publicUrl(sourceUrl).href;
  const id = stableId(source);
  const episodes = [], seen = new Set();
  const reader = createFeedReader(documentUrl, (item, channel) => {
    if (episodes.length >= sampleLimit) return;
    const base = optionalUrl(channel['@_xml:base'], documentUrl) || documentUrl;
    const itemBase = optionalUrl(item['@_xml:base'], base) || base;
    const enclosure = enclosureOf(item, itemBase);
    if (!enclosure) return;
    const identity = text(local(item, 'guid') || local(item, 'id')).slice(0, 4096) || enclosure.audio;
    const episodeId = stableId(`${id}\n${identity}`);
    if (seen.has(episodeId)) return;
    seen.add(episodeId);
    const date = Date.parse(text(local(item, 'pubDate') || local(item, 'published') || local(item, 'updated') || item['dc:date']));
    episodes.push({
      id: episodeId, ...enclosure,
      title: plainText(local(item, 'title'), 1000) || 'Untitled episode',
      description: plainText(item['content:encoded'] || local(item, 'description') || local(item, 'summary') || local(item, 'content'), 4096),
      image: imageOf(item, itemBase),
      duration: durationSeconds(local(item, 'duration')),
      published: Number.isFinite(date) ? new Date(date).toISOString() : new Date(0).toISOString(),
    });
  });
  return {
    reader, episodes,
    result() {
      const channel = reader.header;
      const base = optionalUrl(channel['@_xml:base'], documentUrl) || documentUrl;
      const image = imageOf(channel, base);
      for (const episode of episodes) if (!episode.image) episode.image = image;
      return {
        id, url: source,
        title: plainText(local(channel, 'title'), 500) || new URL(source).hostname,
        author: plainText(local(channel, 'author'), 500),
        description: plainText(local(channel, 'description') || local(channel, 'subtitle')),
        image, episodes,
      };
    },
  };
}

function writeText(reader, value) {
  for (let offset = 0; offset < value.length;) {
    let end = Math.min(offset + FEED_CHUNK_CHARS, value.length);
    if (end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end++;
    reader.write(value.slice(offset, end));
    offset = end;
  }
}

export function parseFeed(xml, sourceUrl, documentUrl = sourceUrl) {
  if (typeof xml !== 'string') throw feedError('The source did not return valid RSS or Atom.', 'FEED_INVALID');
  if (Buffer.byteLength(xml) > MAX_FEED_BYTES) throw feedError('The feed exceeds the 32 MiB safety limit.', 'FEED_TOO_LARGE');
  const parsed = normalization(sourceUrl, documentUrl);
  writeText(parsed.reader, xml);
  parsed.reader.end();
  return parsed.result();
}

// Some RSS endpoints append their website template after the closed feed.
// Discard that suffix only after the XML parser has accepted the entire root.
function feedWriter(reader, allowHtmlTrailer) {
  if (!allowHtmlTrailer) return value => writeText(reader, value);
  let pending = '', trailing = false;
  return (value, final = false) => {
    if (trailing) return;
    const data = pending + value;
    let from = 0;
    for (const match of data.matchAll(/<!doctype html>/ig)) {
      writeText(reader, data.slice(from, match.index));
      if (reader.rootClosed) { trailing = true; pending = ''; return; }
      writeText(reader, match[0]);
      from = match.index + match[0].length;
    }
    let end = final ? data.length : Math.max(from, data.length - ('<!doctype html>'.length - 1));
    if (end > from && end < data.length && /[\ud800-\udbff]/.test(data[end - 1])) end--;
    writeText(reader, data.slice(from, end));
    pending = data.slice(end);
  };
}

// Buffer chunks are decoded incrementally: no complete XML buffer, string or
// DOM is assembled. Probe results deliberately describe only a valid prefix.
export async function parseFeedStream(chunks, sourceUrl, documentUrl = sourceUrl, { probe = false, allowHtmlTrailer = false } = {}) {
  const parsed = normalization(sourceUrl, documentUrl, probe ? 1 : Infinity);
  const write = feedWriter(parsed.reader, allowHtmlTrailer);
  const decoder = new StringDecoder('utf8');
  const limit = probe ? 1024 * 1024 : MAX_FEED_BYTES;
  let bytesRead = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) throw feedError('The feed stream must contain bytes.', 'FEED_INVALID');
    const remaining = limit - bytesRead;
    const buffer = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
    bytesRead += buffer.byteLength;
    write(decoder.write(buffer));
    if (probe && parsed.episodes.length) {
      const complete = parsed.reader.rootClosed;
      if (complete) parsed.reader.end();
      const feed = parsed.result();
      feed.episodes = feed.episodes.slice(0, 1);
      return { ...feed, documentUrl, bytesRead, complete };
    }
    if (chunk.byteLength > remaining || (probe && bytesRead === limit)) {
      if (!probe) throw feedError('The feed exceeds the 32 MiB safety limit.', 'FEED_TOO_LARGE');
      throw feedError('The feed probe reached 1 MiB before finding an audio episode; a full import may still work.', 'FEED_PROBE_LIMIT');
    }
  }
  write(decoder.end(), true);
  parsed.reader.end();
  const feed = parsed.result();
  return probe ? { ...feed, episodes: feed.episodes.slice(0, 1), documentUrl, bytesRead, complete: true } : feed;
}

async function readFeed(url, signal, probe) {
  const source = publicUrl(url).href;
  const remote = await requestPublic(source, {
    signal, timeoutMs: probe ? 10_000 : 30_000,
    headers: {
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
      ...(probe ? { Range: 'bytes=0-1048575' } : {}),
    },
  });
  try {
    const { response } = remote;
    if (response.statusCode !== 200 && !(probe && response.statusCode === 206 && /^bytes 0-\d+\/(?:\d+|\*)$/.test(response.headers['content-range'] || ''))) throw feedError('The remote server did not return a usable feed response.', 'FEED_UNAVAILABLE');
    if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') throw feedError('Unexpected remote feed content encoding.', 'FEED_ENCODING');
    if (Number(response.headers['content-length']) > MAX_FEED_BYTES) throw feedError('The feed exceeds the 32 MiB safety limit.', 'FEED_TOO_LARGE');
    const rssType = /^application\/rss\+xml(?:\s*;|$)/i.test(response.headers['content-type'] || '');
    return await parseFeedStream(response, source, remote.url.href, { probe, allowHtmlTrailer: rssType });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw feedError('The remote feed response could not be read.', 'FEED_UNAVAILABLE');
  } finally { remote.close(); }
}

export async function fetchFeed(url, signal) { return readFeed(url, signal, false); }
export async function probeFeed(url, signal) { return readFeed(url, signal, true); }

