import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './input.mjs';
import { requestPublic } from './network.mjs';

const MAX_AUDIO_BYTES = 512 * 1024 * 1024;

export function mediaRange(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 80 || !/^bytes=(?:\d+-\d*|-\d+)$/.test(value)) throw new HttpError(400, 'Only a single byte range is supported.');
  const [start, end] = value.slice(6).split('-');
  if ([start, end].some(part => part && (!Number.isSafeInteger(Number(part)) || Number(part) > MAX_AUDIO_BYTES)) || (start && end && Number(end) < Number(start)) || (!start && Number(end) === 0)) throw new HttpError(400, 'Invalid byte range.');
  return value;
}

export async function streamMedia(request, response, enclosure, signal) {
  const range = mediaRange(request.headers.range);
  const remote = await requestPublic(enclosure.audio, {
    signal, timeoutMs: 15 * 60_000, method: request.method,
    headers: { Accept: 'audio/*, application/ogg;q=0.9', ...(range ? { Range: range } : {}) },
  });
  try {
    const upstream = remote.response;
    if (upstream.statusCode === 416) {
      const contentRange = upstream.headers['content-range'];
      if (/^bytes \*\/\d+$/.test(contentRange || '') && Number(contentRange.split('/')[1]) <= MAX_AUDIO_BYTES) response.setHeader('Content-Range', contentRange);
      throw new HttpError(416, 'The requested audio range is unavailable.');
    }
    if (![200, 206].includes(upstream.statusCode)) throw new HttpError(502, 'The audio provider did not return a usable response.');
    const type = (upstream.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^audio\/[a-z0-9.+-]+$/.test(type) && type !== 'application/ogg') throw new HttpError(502, 'The provider did not return an audio content type.');
    if (upstream.headers['content-encoding'] && upstream.headers['content-encoding'] !== 'identity') throw new HttpError(502, 'Unexpected audio content encoding.');
    const length = upstream.headers['content-length'];
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_AUDIO_BYTES)) throw new HttpError(502, 'The audio exceeds the streaming limit.');
    let contentRange;
    if (upstream.statusCode === 206) {
      contentRange = upstream.headers['content-range'];
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange || '');
      if (!range || !match || Number(match[1]) > Number(match[2]) || Number(match[2]) >= Number(match[3]) || Number(match[3]) > MAX_AUDIO_BYTES || (length !== undefined && Number(length) !== Number(match[2]) - Number(match[1]) + 1)) throw new HttpError(502, 'The audio provider returned an invalid byte range.');
    }
    response.statusCode = upstream.statusCode;
    response.setHeader('Content-Type', type);
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Cache-Control', 'private, no-store');
    if (length !== undefined) response.setHeader('Content-Length', length);
    if (contentRange) response.setHeader('Content-Range', contentRange);
    if (request.method === 'HEAD') { response.end(); return; }
    let bytes = 0;
    const bound = new Transform({ transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_AUDIO_BYTES) callback(new HttpError(502, 'The audio exceeds the streaming limit.'));
      else callback(null, chunk);
    } });
    await pipeline(upstream, bound, response, { signal });
  } finally { remote.close(); }
}
