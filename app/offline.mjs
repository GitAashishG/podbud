// Audio storage is intentionally independent of the replaceable app-shell cache.
export const AUDIO_CACHE = 'podbud-audio-v1';
const AUDIO_PATH = '/offline-audio/';
const INFO_PATH = '/offline-audio-info/';
const MAX_EPISODE_BYTES = 250 * 1024 * 1024;
const MAX_CACHE_BYTES = 1024 * 1024 * 1024;
const MAX_EPISODES = 50;
const STORAGE_RESERVE = 16 * 1024 * 1024;
let initialization;
let storageQueue = Promise.resolve();

export function offlineURL(id) {
  if (typeof id !== 'string' || !id || id.length > 2048) throw new TypeError('An episode id is required.');
  return AUDIO_PATH + encodeURIComponent(id);
}

const infoURL = id => INFO_PATH + encodeURIComponent(id);
const audioCache = () => {
  if (!globalThis.caches) throw new Error('Offline downloads require HTTPS and browser storage.');
  return caches.open(AUDIO_CACHE);
};

function waitFor(promise, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 20000); })
  ]).finally(() => clearTimeout(timer));
}

export function initOffline() {
  if (initialization) return initialization;
  initialization = (async () => {
    const serviceWorker = globalThis.navigator?.serviceWorker;
    if (!serviceWorker || !globalThis.caches || globalThis.isSecureContext === false) {
      throw new Error('Offline listening requires a browser with service workers on HTTPS.');
    }
    const registration = await serviceWorker.register('/sw.js', {
      scope: '/', type: 'module', updateViaCache: 'none'
    });
    await waitFor(serviceWorker.ready, 'The offline player could not finish installing. Try again online.');
    if (!registration.active) throw new Error('The offline player is not active. Reopen the app online.');
    if (!serviceWorker.controller) {
      let controlled;
      const claimed = new Promise(resolve => {
        controlled = () => { if (serviceWorker.controller) resolve(); };
        serviceWorker.addEventListener('controllerchange', controlled);
      });
      registration.active.postMessage({ type: 'CLAIM_CLIENTS' });
      try {
        controlled();
        await waitFor(claimed, 'Reopen the app to enable offline playback.');
      } finally {
        serviceWorker.removeEventListener('controllerchange', controlled);
      }
    }
    return registration;
  })().catch(error => { initialization = undefined; throw error; });
  return initialization;
}

function episodeId(request) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(AUDIO_PATH)) return null;
  try { return decodeURIComponent(url.pathname.slice(AUDIO_PATH.length)) || null; }
  catch { return null; }
}

export async function listSaved() {
  const cache = await audioCache();
  return (await cache.keys()).map(episodeId).filter(id => id !== null);
}

function withStorageLock(task, signal) {
  // Web Locks coordinate quotas and deletion across app tabs. The queue is the
  // fallback for older browsers; Cache.put itself still commits atomically.
  if (globalThis.navigator?.locks) {
    return navigator.locks.request('podbud-download-storage', { mode: 'exclusive', ...(signal ? { signal } : {}) }, task);
  }
  const result = storageQueue.then(() => { signal?.throwIfAborted(); return task(); });
  storageQueue = result.catch(() => {});
  return result;
}

async function storedSize(cache, id, response) {
  const info = await cache.match(infoURL(id));
  if (info) {
    try {
      const { bytes } = await info.json();
      if (Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_EPISODE_BYTES) return bytes;
    } catch { /* An interrupted metadata write must not hide cached audio. */ }
  }
  const reserved = Number(response.headers.get('x-podbud-reserved-bytes'));
  return reserved > 0 && reserved <= MAX_EPISODE_BYTES ? reserved : MAX_EPISODE_BYTES;
}

function contentLength(response) {
  const encoding = response.headers.get('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') return null;
  const value = response.headers.get('content-length');
  if (!value || !/^\d+$/.test(value)) return null;
  const length = Number(value);
  return Number.isSafeInteger(length) ? length : null;
}

function validateAudio(response) {
  const type = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (response.status !== 200 || response.type === 'opaque' || response.headers.has('content-range') || !response.body) {
    throw new Error('The publisher did not provide a complete audio download.');
  }
  if (!/^audio\/[a-z0-9.+-]+$/.test(type) && !['application/octet-stream', 'application/ogg', 'application/mp4'].includes(type)) {
    throw new Error('The publisher returned an unsupported audio type.');
  }
  return type;
}

async function downloadResponse(episode, signal) {
  let url;
  try { url = new URL(episode.audio); }
  catch { throw new Error('This episode has no valid audio address.'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('This episode has no public HTTP or HTTPS audio address.');
  }
  if (url.protocol === 'https:') {
    let direct;
    try {
      direct = await fetch(url.href, {
        mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal
      });
      if (direct.url && new URL(direct.url).protocol !== 'https:') throw new Error('Insecure audio redirect.');
      validateAudio(direct);
      return direct;
    } catch (error) {
      if (direct?.body) await direct.body.cancel().catch(() => {});
      signal.throwIfAborted();
      // A CORS restriction or publisher denial may be recoverable through the
      // bounded, stateless relay. Storage/size failures never cause a retry.
    }
  }
  const response = await fetch('/api/media/' + encodeURIComponent(episode.id), {
    mode: 'same-origin', credentials: 'same-origin', referrerPolicy: 'no-referrer', cache: 'no-store', signal
  });
  try { validateAudio(response); }
  catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
  return response;
}

export async function saveEpisode(episode, { signal, onProgress } = {}) {
  const key = offlineURL(episode?.id);
  signal?.throwIfAborted();
  await initOffline();
  return withStorageLock(async () => {
    signal?.throwIfAborted();
    const cache = await audioCache();
    if (await cache.match(key)) return key;
    const keys = (await cache.keys()).filter(request => episodeId(request) !== null);
    if (keys.length >= MAX_EPISODES) throw new Error('The 50-download limit is reached. Remove an episode first.');
    let used = 0;
    for (const request of keys) {
      const response = await cache.match(request);
      if (response) used += await storedSize(cache, episodeId(request), response);
    }
    let limit = Math.min(MAX_EPISODE_BYTES, MAX_CACHE_BYTES - used);
    if (navigator.storage?.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      if (Number.isFinite(quota) && Number.isFinite(usage)) limit = Math.min(limit, Math.max(0, quota - usage - STORAGE_RESERVE));
    }
    if (limit <= 0) throw new Error('Offline storage is full. Remove downloads or free device storage.');
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timeout = setTimeout(() => controller.abort(new DOMException('The download timed out. Try again on a better connection.', 'TimeoutError')), 20 * 60 * 1000);
    let bytes = 0;
    let reader;
    let committed = false;
    try {
      const response = await downloadResponse(episode, controller.signal);
      const total = contentLength(response);
      if (total === 0 || (total !== null && total > limit)) {
        await response.body.cancel();
        throw new Error(total === 0 ? 'The publisher returned an empty audio file.' : 'This download exceeds the available storage or the 250 MB episode limit.');
      }
      const headers = new Headers({
        'Content-Type': response.headers.get('content-type'),
        'Cache-Control': 'no-store',
        'X-Podbud-Reserved-Bytes': String(total ?? limit)
      });
      if (total !== null) headers.set('Content-Length', String(total));
      reader = response.body.getReader();
      onProgress?.(0, total);
      const body = new ReadableStream({
        async pull(stream) {
          try {
            controller.signal.throwIfAborted();
            const chunk = await reader.read();
            controller.signal.throwIfAborted();
            if (chunk.done) {
              if (!bytes || (total !== null && bytes !== total)) throw new Error('The audio download ended before it was complete.');
              stream.close();
              return;
            }
            bytes += chunk.value.byteLength;
            if (bytes > limit || (total !== null && bytes > total)) throw new Error('The audio download exceeds its storage limit or declared length.');
            onProgress?.(bytes, total);
            stream.enqueue(chunk.value);
          } catch (error) {
            stream.error(error);
            controller.abort(error);
            await reader.cancel(error).catch(() => {});
          }
        },
        cancel(reason) { controller.abort(reason); return reader.cancel(reason); }
      });
      await cache.put(key, new Response(body, { headers }));
      committed = true;
      controller.signal.throwIfAborted();
      await cache.put(infoURL(episode.id), Response.json({ bytes }));
      controller.signal.throwIfAborted();
      // Persistence is a request, never a guarantee (especially on iOS).
      if (navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
      return key;
    } catch (error) {
      controller.abort(error);
      await reader?.cancel(error).catch(() => {});
      if (committed) {
        await cache.delete(key);
        await cache.delete(infoURL(episode.id));
      }
      signal?.throwIfAborted();
      throw controller.signal.reason || error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }, signal);
}

export async function removeEpisode(id) {
  const key = offlineURL(id);
  return withStorageLock(async () => {
    const cache = await audioCache();
    const removed = await cache.delete(key);
    await cache.delete(infoURL(id));
    return removed;
  });
}

function parseRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

function rangeStream(body, start, length) {
  const reader = body.getReader();
  let skip = start;
  let remaining = length;
  return new ReadableStream({
    async pull(stream) {
      try {
        while (remaining > 0) {
          const { value, done } = await reader.read();
          if (done) throw new Error('The saved audio is incomplete. Remove it and download it again.');
          if (skip >= value.byteLength) { skip -= value.byteLength; continue; }
          const count = Math.min(remaining, value.byteLength - skip);
          stream.enqueue(value.subarray(skip, skip + count));
          skip = 0;
          remaining -= count;
          if (!remaining) { stream.close(); await reader.cancel(); }
          return;
        }
      } catch (error) { stream.error(error); await reader.cancel(error).catch(() => {}); }
    },
    cancel(reason) { return reader.cancel(reason); }
  });
}

// Shared with the service worker so byte-range behavior can be tested using
// native Request/Response streams, without a browser or loading whole files.
export async function respondToAudio(request, cache) {
  const url = new URL(request.url);
  const key = url.origin + url.pathname;
  const headers = new Headers({ 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' });
  if (!['GET', 'HEAD'].includes(request.method)) {
    headers.set('Allow', 'GET, HEAD');
    return new Response(null, { status: 405, headers });
  }
  const cached = await cache.match(key);
  if (!cached) return new Response(null, { status: 404, headers });
  headers.set('Content-Type', cached.headers.get('content-type') || 'application/octet-stream');
  const id = episodeId({ url: key });
  const info = id !== null ? await cache.match(new URL(infoURL(id), url.origin).href) : null;
  let size = null;
  if (info) {
    try {
      const data = await info.json();
      if (Number.isSafeInteger(data.bytes) && data.bytes > 0 && data.bytes <= MAX_EPISODE_BYTES) size = data.bytes;
    } catch { /* Older complete downloads may not have their size sidecar. */ }
  }
  size ??= contentLength(cached);
  // Only interrupted metadata writes or older entries take this native Blob
  // fallback. Ordinary ranges stream through the cached body with bounded RAM.
  let body = cached.body;
  if (size === null) {
    const blob = await cached.blob();
    size = blob.size;
    body = blob.stream();
  }
  headers.set('Content-Length', String(size));
  const range = request.headers.get('range');
  if (!range || request.headers.has('if-range')) {
    if (request.method === 'HEAD') { await body?.cancel(); return new Response(null, { headers }); }
    return new Response(body, { headers });
  }
  const bounds = parseRange(range, size);
  if (!bounds) {
    await body?.cancel();
    headers.set('Content-Range', `bytes */${size}`);
    headers.set('Content-Length', '0');
    return new Response(null, { status: 416, headers });
  }
  const length = bounds.end - bounds.start + 1;
  headers.set('Content-Range', `bytes ${bounds.start}-${bounds.end}/${size}`);
  headers.set('Content-Length', String(length));
  if (request.method === 'HEAD') {
    await body?.cancel();
    return new Response(null, { status: 206, headers });
  }
  return new Response(rangeStream(body, bounds.start, length), { status: 206, headers });
}
