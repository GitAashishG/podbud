import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIO_CACHE, initOffline, listSaved, offlineURL, removeEpisode, respondToAudio, saveEpisode } from '../offline.mjs';

const ORIGIN = 'https://podbud.test';
const original = {
  caches: Object.getOwnPropertyDescriptor(globalThis, 'caches'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  fetch: globalThis.fetch
};

// A small atomic Cache API stand-in. Only test fixtures are buffered here;
// production code passes native streams directly to Cache.put.
class MemoryCache {
  entries = new Map();
  key(value) { return new URL(typeof value === 'string' ? value : value.url, ORIGIN).href; }
  async match(key) {
    const entry = this.entries.get(this.key(key));
    return entry ? new Response(entry.bytes.slice(), { status: entry.status, headers: entry.headers }) : undefined;
  }
  async put(key, response) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    this.entries.set(this.key(key), { bytes, status: response.status, headers: [...response.headers] });
  }
  async delete(key) { return this.entries.delete(this.key(key)); }
  async keys() { return [...this.entries.keys()].map(url => new Request(url)); }
}

let cache;
const registration = { active: { postMessage() {} } };
const navigator = {
  serviceWorker: {
    controller: {}, ready: Promise.resolve(registration),
    async register(url, options) {
      assert.equal(url, '/sw.js');
      assert.equal(options.type, 'module');
      return registration;
    }
  },
  storage: { async estimate() { return { quota: 4 * 1024 ** 3, usage: 0 }; } }
};
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator });
Object.defineProperty(globalThis, 'caches', {
  configurable: true,
  value: { async open(name) { assert.equal(name, AUDIO_CACHE); return cache; } }
});
after(() => {
  for (const name of ['caches', 'navigator']) {
    if (original[name]) Object.defineProperty(globalThis, name, original[name]);
    else delete globalThis[name];
  }
  globalThis.fetch = original.fetch;
});
beforeEach(() => {
  cache = new MemoryCache();
  globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
});

const request = (range, method = 'GET', extra = {}) => new Request(ORIGIN + offlineURL('ep/one'), {
  method, headers: { ...(range === undefined ? {} : { Range: range }), ...extra }
});
async function saved({ metadata = true, length = true } = {}) {
  await cache.put(offlineURL('ep/one'), new Response('0123456789', {
    headers: { 'Content-Type': 'audio/mpeg', ...(length ? { 'Content-Length': '10' } : {}) }
  }));
  if (metadata) await cache.put('/offline-audio-info/ep%2Fone', Response.json({ bytes: 10 }));
}
const episode = { id: 'ep/one', audio: 'https://publisher.test/episode.mp3' };

for (const [range, expected, contentRange] of [
  ['bytes=2-5', '2345', 'bytes 2-5/10'],
  ['bytes=6-', '6789', 'bytes 6-9/10'],
  ['bytes=-3', '789', 'bytes 7-9/10'],
  ['bytes=-99', '0123456789', 'bytes 0-9/10'],
  ['bytes=8-99', '89', 'bytes 8-9/10'],
  ['bytes=0-0', '0', 'bytes 0-0/10']
]) {
  test(`offline seek ${range}`, async () => {
    await saved();
    const response = await respondToAudio(request(range), cache);
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), contentRange);
    assert.equal(response.headers.get('content-length'), String(expected.length));
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(await response.text(), expected);
  });
}

for (const range of ['bytes=10-', 'bytes=8-7', 'bytes=-0', 'bytes=-', 'bytes=0-1,4-5', 'items=0-1', 'bytes=9007199254740992-']) {
  test(`unsatisfiable or unsupported range ${range}`, async () => {
    await saved();
    const response = await respondToAudio(request(range), cache);
    assert.equal(response.status, 416);
    assert.equal(response.headers.get('content-range'), 'bytes */10');
    assert.equal(response.headers.get('content-length'), '0');
    assert.equal(await response.text(), '');
  });
}

test('full GET and HEAD preserve complete byte length without a network request', async () => {
  await saved();
  const full = await respondToAudio(request(), cache);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-length'), '10');
  assert.equal(await full.text(), '0123456789');
  const head = await respondToAudio(request(undefined, 'HEAD'), cache);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(head.body, null);
  const range = await respondToAudio(request('bytes=4-7', 'HEAD'), cache);
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 4-7/10');
  assert.equal(range.headers.get('content-length'), '4');
  assert.equal(range.body, null);
  assert.equal((await respondToAudio(request('bytes=99-', 'HEAD'), cache)).status, 416);
});

test('If-Range without a matching validator returns the complete representation', async () => {
  await saved();
  const response = await respondToAudio(request('bytes=4-7', 'GET', { 'If-Range': '"old"' }), cache);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '0123456789');
});

test('seek after reopen uses persisted size metadata for chunked publisher audio', async () => {
  await saved({ length: false });
  // Reconstruct from persisted bytes, with no in-memory download state.
  const reopened = new MemoryCache();
  reopened.entries = new Map(cache.entries);
  const response = await respondToAudio(request('bytes=7-'), reopened);
  assert.equal(response.status, 206);
  assert.equal(await response.text(), '789');
});

test('complete audio remains seekable when a size sidecar is missing', async () => {
  await saved({ length: false, metadata: false });
  const response = await respondToAudio(request('bytes=-2'), cache);
  assert.equal(response.headers.get('content-range'), 'bytes 8-9/10');
  assert.equal(await response.text(), '89');
});

test('missing saved files are 404 and offline endpoints reject writes', async () => {
  assert.equal((await respondToAudio(request(), cache)).status, 404);
  const response = await respondToAudio(request(undefined, 'POST'), cache);
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, HEAD');
});

test('direct save omits credentials/referrer and lists actual cached audio, not sidecars', async () => {
  const progress = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(url, episode.audio);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.mode, 'cors');
    return new Response('0123456789', { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '10' } });
  };
  await initOffline();
  assert.equal(await saveEpisode(episode, { onProgress: (bytes, total) => progress.push([bytes, total]) }), offlineURL(episode.id));
  assert.deepEqual(progress[0], [0, 10]);
  assert.deepEqual(progress.at(-1), [10, 10]);
  assert.deepEqual(await listSaved(), [episode.id]);
  assert.equal(await removeEpisode(episode.id), true);
  assert.deepEqual(await listSaved(), []);
  assert.equal(cache.entries.size, 0);
});

test('blocked publisher CORS falls back to the same-origin stateless relay', async () => {
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    if (calls === 1) throw new TypeError('CORS blocked');
    assert.equal(url, '/api/media/ep%2Fone');
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return new Response('audio', { headers: { 'Content-Type': 'audio/mpeg' } });
  };
  const progress = [];
  await saveEpisode(episode, { onProgress: (bytes, total) => progress.push([bytes, total]) });
  assert.equal(calls, 2);
  assert.deepEqual(progress.at(-1), [5, null]);
  const response = await respondToAudio(request('bytes=-2'), cache);
  assert.equal(response.headers.get('content-range'), 'bytes 3-4/5');
  assert.equal(await response.text(), 'io');
});

test('HTML and partial publisher responses are not committed as audio', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return calls === 1
      ? new Response('<html>denied</html>', { headers: { 'Content-Type': 'text/html' } })
      : new Response('partial', { status: 206, headers: { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 0-6/100' } });
  };
  await assert.rejects(saveEpisode(episode), /complete audio/);
  assert.deepEqual(await listSaved(), []);
});

test('truncated declared-length audio is never cached', async () => {
  globalThis.fetch = async () => new Response('short', { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '100' } });
  await assert.rejects(saveEpisode(episode), /before it was complete/);
  assert.deepEqual(await listSaved(), []);
  assert.equal(cache.entries.size, 0);
});

test('already-aborted and mid-download cancellations leave no partial cache entries', async () => {
  const before = new AbortController();
  before.abort();
  await assert.rejects(saveEpisode(episode, { signal: before.signal }), { name: 'AbortError' });
  const during = new AbortController();
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode('first')); stream.enqueue(new TextEncoder().encode('second')); stream.close(); }
  }), { headers: { 'Content-Type': 'audio/mpeg' } });
  await assert.rejects(saveEpisode(episode, {
    signal: during.signal,
    onProgress(bytes) { if (bytes > 0) during.abort(); }
  }), { name: 'AbortError' });
  assert.deepEqual(await listSaved(), []);
  assert.equal(cache.entries.size, 0);
});

test('quota rejection after audio commit rolls back the complete file too', async () => {
  const put = cache.put.bind(cache);
  cache.put = async (key, response) => {
    if (String(key).startsWith('/offline-audio-info/')) throw new DOMException('Storage full', 'QuotaExceededError');
    return put(key, response);
  };
  globalThis.fetch = async () => new Response('audio', { headers: { 'Content-Type': 'audio/mpeg' } });
  await assert.rejects(saveEpisode(episode), { name: 'QuotaExceededError' });
  assert.deepEqual(await listSaved(), []);
  assert.equal(cache.entries.size, 0);
});

test('oversize declared download is refused before reading or storing its body', async () => {
  globalThis.fetch = async () => new Response('tiny fixture', {
    headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(251 * 1024 ** 2) }
  });
  await assert.rejects(saveEpisode(episode), /250 MB/);
  assert.deepEqual(await listSaved(), []);
});
