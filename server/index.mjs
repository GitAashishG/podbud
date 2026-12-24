import http from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Store } from './store.mjs';
import { HttpError, identifier, keys, publicUrl } from './input.mjs';
import { fetchFeed } from './feeds.mjs';
import { searchDirectory } from './discovery.mjs';
import { streamMedia } from './media.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BODY_LIMIT = 128 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

function sendJson(request, response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  response.end(request.method === 'HEAD' ? undefined : body);
}

export function exactOrigin(value) {
  if (!value) return null;
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('PODBUD_ORIGIN must be an exact HTTP(S) origin.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== value || parsed.username || parsed.password) throw new Error('PODBUD_ORIGIN must be an exact HTTP(S) origin without a trailing slash.');
  return value;
}

export function checkWriteOrigin(request, configuredOrigin) {
  const origin = request.headers.origin;
  const site = request.headers['sec-fetch-site'];
  if (site && !['same-origin', 'none'].includes(site)) throw new HttpError(403, 'Cross-origin writes are not allowed.');
  let expected = configuredOrigin;
  if (!expected) {
    const host = request.headers.host;
    if (!host || /[\s\/@\\?#]/.test(host)) throw new HttpError(403, 'A same-origin request is required.');
    try { expected = new URL(`${request.socket.encrypted ? 'https' : 'http'}://${host}`).origin; } catch { throw new HttpError(403, 'A same-origin request is required.'); }
  }
  if (typeof origin !== 'string' || origin !== expected) throw new HttpError(403, 'A same-origin request is required.');
}

async function jsonBody(request) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(request.headers['content-type'] || '')) throw new HttpError(415, 'Use application/json.');
  if (Number(request.headers['content-length']) > BODY_LIMIT) { request.resume(); throw new HttpError(413, 'Request body is too large.'); }
  const body = await new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    const cleanup = () => { request.off('data', onData); request.off('end', onEnd); request.off('error', onError); request.off('aborted', onAborted); };
    const fail = error => { cleanup(); request.resume(); reject(error); };
    const onData = chunk => {
      size += chunk.length;
      if (size > BODY_LIMIT) fail(new HttpError(413, 'Request body is too large.'));
      else chunks.push(chunk);
    };
    const onEnd = () => { cleanup(); resolveBody(Buffer.concat(chunks, size).toString('utf8')); };
    const onError = () => fail(new HttpError(400, 'Unable to read request body.'));
    const onAborted = () => fail(new HttpError(400, 'Request body was interrupted.'));
    request.on('data', onData); request.once('end', onEnd); request.once('error', onError); request.once('aborted', onAborted);
  });
  try { return JSON.parse(body); } catch { throw new HttpError(400, 'Request body must be valid JSON.'); }
}

function staticTarget(pathname) {
  if (pathname === '/') return 'app/index.html';
  if (pathname === '/sw.js') return 'app/sw.js';
  if (pathname === '/manifest.webmanifest') return 'app/manifest.webmanifest';
  if (/^\/designs\/(?:edition|receiver|index|sleeve)\.html$/.test(pathname)) return pathname.slice(1);
  if (/^\/(?:app|assets)\/.+/.test(pathname)) return pathname.slice(1);
  return null;
}

async function serveStatic(request, response, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { throw new HttpError(400, 'Invalid path encoding.'); }
  const target = staticTarget(decoded);
  if (!target || decoded.includes('\\') || decoded.includes('\0') || decoded.split('/').some(part => part.startsWith('.'))) throw new HttpError(404, 'Not found.');
  const type = MIME[extname(target).toLowerCase()];
  if (!type) throw new HttpError(404, 'Not found.');
  let filename, info;
  try {
    filename = await realpath(resolve(ROOT, target));
    if (!filename.startsWith(`${resolve(ROOT, target.split('/')[0])}${sep}`)) throw new HttpError(404, 'Not found.');
    info = await stat(filename);
    if (!info.isFile()) throw new HttpError(404, 'Not found.');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw new HttpError(404, 'Not found.');
    throw error;
  }
  response.setHeader('Content-Type', type);
  response.setHeader('Content-Length', info.size);
  response.setHeader('Cache-Control', 'no-cache');
  if (extname(target) === '.html') response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https:; media-src 'self' https:; connect-src 'self' https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'");
  if (pathname === '/sw.js') response.setHeader('Service-Worker-Allowed', '/');
  if (request.method === 'HEAD') response.end();
  else await pipeline(createReadStream(filename), response);
}

export function createApplication({ dataDir = process.env.PODBUD_DATA || './data', origin = process.env.PODBUD_ORIGIN, background = true } = {}) {
  const configuredOrigin = exactOrigin(origin);
  const store = new Store(resolve(dataDir, 'podbud.sqlite'));
  const work = new Set();
  const controllers = new Set();
  const feedRequests = new Set();
  const active = { search: 0, feed: 0, media: 0, refresh: 0 };
  let closing = false;
  let feedLane = Promise.resolve();

  async function limited(kind, limit, fn) {
    if (closing) throw new HttpError(503, 'The server is shutting down.');
    if (active[kind] >= limit) throw new HttpError(429, 'Too many requests. Please try again shortly.');
    active[kind]++;
    try { return await fn(); } finally { active[kind]--; }
  }

  function refreshSource(url, options = {}) {
    const request = feedLane.then(() => ingestSource(url, options));
    feedLane = request.catch(() => {});
    return request;
  }

  async function ingestSource(url, { follow = false, signal } = {}) {
    signal?.throwIfAborted();
    if (closing) throw new HttpError(503, 'The server is shutting down.');
    const controller = new AbortController();
    controllers.add(controller);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const pending = fetchFeed(url, combined);
    feedRequests.add(pending);
    try {
      const feed = await pending;
      if (follow && !feed.episodes.length) throw new HttpError(422, 'This feed does not have any public audio episodes.');
      if (!closing && !combined.aborted) store.ingest(feed, { follow });
    } finally {
      feedRequests.delete(pending);
      controllers.delete(controller);
    }
  }

  async function refreshAll(signal) {
    const sources = store.sources();
    const deadline = AbortSignal.timeout(120_000);
    const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let failures = 0;
    for (const source of sources) {
      if (bounded.aborted || closing) { failures++; break; }
      try { await refreshSource(source.url, { signal: bounded }); } catch { failures++; }
    }
    if (failures) throw new HttpError(502, 'Some sources could not be refreshed. Saved episodes and listening data have been retained.');
  }

  const handler = async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const controller = new AbortController();
    controllers.add(controller);
    const onClose = () => { if (!response.writableFinished) controller.abort(new HttpError(499, 'Request cancelled.')); };
    response.once('close', onClose);
    try {
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new HttpError(400, 'Invalid request target.');
      const url = new URL(request.url, 'http://podbud.invalid');
      const path = url.pathname;
      const read = request.method === 'GET' || request.method === 'HEAD';
      if (path === '/healthz' && read) { sendJson(request, response, 200, { ok: true }); return; }
      if (path === '/api/state' && read) { sendJson(request, response, 200, store.state()); return; }
      if (path === '/api/search' && read) {
        const results = await limited('search', 2, () => searchDirectory(url.searchParams.get('q') || '', controller.signal));
        sendJson(request, response, 200, results); return;
      }
      if (path.startsWith('/api/media/') && read) {
        const id = identifier(path.slice('/api/media/'.length));
        const enclosure = store.enclosure(id);
        if (!enclosure) throw new HttpError(404, 'Episode not found.');
        await limited('media', 4, () => streamMedia(request, response, enclosure, controller.signal));
        return;
      }
      if (path.startsWith('/api/')) {
        if (request.method !== 'POST' || !['/api/actions', '/api/feeds', '/api/refresh'].includes(path)) throw new HttpError(404, 'API endpoint not found.');
        checkWriteOrigin(request, configuredOrigin);
        const body = await jsonBody(request);
        if (path === '/api/actions') { sendJson(request, response, 200, store.apply(body)); return; }
        if (path === '/api/feeds') {
          keys(body, ['url']);
          const source = publicUrl(body.url).href;
          await limited('feed', 1, () => refreshSource(source, { follow: true, signal: controller.signal }));
        } else {
          keys(body, []);
          await limited('refresh', 1, () => refreshAll(controller.signal));
        }
        sendJson(request, response, 200, store.state()); return;
      }
      if (!read) throw new HttpError(405, 'Method not allowed.');
      await serveStatic(request, response, path);
    } catch (error) {
      if (response.headersSent || response.destroyed) response.destroy();
      else {
        const status = error instanceof HttpError ? error.status : 500;
        if (status === 500) console.error('Podbud request failed.');
        sendJson(request, response, status, { error: error instanceof HttpError ? error.message : 'Internal server error.' });
      }
    } finally {
      controllers.delete(controller);
      response.off('close', onClose);
    }
  };
  const server = http.createServer({ maxHeaderSize: 16_384, requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    const pending = handler(request, response).finally(() => work.delete(pending));
    work.add(pending);
  });
  server.maxHeadersCount = 100;
  server.keepAliveTimeout = 5000;
  server.maxRequestsPerSocket = 1000;
  let timer;
  async function backgroundRefresh() {
    if (closing) return;
    try { await limited('refresh', 1, () => refreshAll()); }
    catch (error) { if (error.status !== 429 && !closing) console.warn('Podbud could not refresh every source; it will retry on the next interval.'); }
    finally { if (!closing) { timer = setTimeout(backgroundRefresh, 30 * 60_000); timer.unref(); } }
  }
  if (background) { timer = setTimeout(backgroundRefresh, 10_000); timer.unref(); }

  async function close() {
    closing = true;
    clearTimeout(timer);
    for (const controller of controllers) controller.abort(new HttpError(503, 'The server is shutting down.'));
    const stopped = server.listening ? new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose())) : Promise.resolve();
    server.closeAllConnections();
    await Promise.allSettled([...work, ...feedRequests]);
    await stopped;
    store.close();
  }
  return { server, store, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
  const host = process.env.HOST || '127.0.0.1';
  const app = createApplication();
  app.server.listen(port, host, () => console.log(`Podbud listening on ${host}:${port}`));
  app.server.on('error', error => { console.error(`Podbud server error: ${error.code || 'unknown'}`); process.exitCode = 1; });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await app.close(); } catch { console.error('Podbud could not shut down cleanly.'); process.exitCode = 1; }
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
