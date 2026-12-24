import test from 'node:test';
import assert from 'node:assert/strict';
import { checkWriteOrigin, exactOrigin } from './index.mjs';
import { isPublicAddress, publicUrl, validateActions } from './input.mjs';
import { mediaRange } from './media.mjs';
import { durationSeconds, parseFeed } from './feeds.mjs';

const rejects = fn => assert.throws(fn, error => error.status >= 400 && error.status < 600);

test('public URL validation blocks local, obfuscated, credentialed and non-HTTP targets', () => {
  for (const url of [
    'http://localhost/feed', 'http://show.local/feed', 'http://metadata.google.internal/',
    'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/',
    'http://169.254.169.254/', 'https://10.2.3.4/', 'http://100.64.0.1/',
    'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[64:ff9b::a00:1]/',
    'http://[2002:7f00:1::]/', 'http://[2001:db8::1]/', 'http://[fc00::1]/',
    'https://user:password@podcasts.example.net/', 'file:///etc/passwd',
    'https://podcasts.example.net:3000/feed', 'https://podcasts.example.net\\@127.0.0.1/',
    ' https://podcasts.example.net/feed',
  ]) rejects(() => publicUrl(url));
  assert.equal(publicUrl('https://podcasts.example.net/feed#episode').href, 'https://podcasts.example.net/feed');
  assert.equal(publicUrl('../audio.mp3', 'https://cdn.example.net/show/feed.xml').href, 'https://cdn.example.net/audio.mp3');
});

test('DNS answer eligibility excludes reserved and IPv6 transition addresses', () => {
  for (const address of ['0.1.2.3', '172.31.0.1', '192.168.1.1', '192.0.0.8', '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255', '::', '::ffff:8.8.8.8', 'fe80::1', 'ff02::1', '2001::1', '2001:20::1', '3fff::1']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublicAddress(address), true, address);
});

test('malformed batches and future timestamp poisoning are rejected before writes', () => {
  for (const body of [
    null, [], {}, { actions: [] }, { actions: [{ type: 'replaceState', state: {} }] },
    { actions: [{ type: 'favorite', id: 'a', value: 'false' }] },
    { actions: [{ type: 'settings', value: { speed: Infinity } }] },
    { actions: [{ type: 'settings', value: { arbitrary: true } }] },
    { actions: [{ type: 'queueOrder', ids: ['a', 'a'] }] },
    { actions: [{ type: 'progress', id: 'a', position: 11, duration: 5, played: false, updatedAt: 1000 }] },
    { actions: [{ type: 'progress', id: 'a', position: 1, duration: 5, played: false, updatedAt: 999_999 }] },
    { actions: [{ type: 'current', id: 'a', updatedAt: 999_999 }] },
    { actions: [{ type: 'current', id: 'a', updatedAt: null }] },
  ]) rejects(() => validateActions(body, 1000));
  assert.equal(validateActions({ actions: [{ type: 'progress', id: 'a', position: 2, duration: 5, played: false, updatedAt: '1970-01-01T00:00:01.000Z' }] }, 1000)[0].updatedAt, 1000);
});

test('writes require an exact origin and cannot trust proxy headers', () => {
  const request = (headers = {}) => ({ headers: { host: '127.0.0.1:8787', ...headers }, socket: {} });
  rejects(() => checkWriteOrigin(request(), null));
  rejects(() => checkWriteOrigin(request({ origin: 'https://evil.example.net' }), null));
  rejects(() => checkWriteOrigin(request({ origin: 'http://127.0.0.1:8787', 'sec-fetch-site': 'cross-site' }), null));
  rejects(() => checkWriteOrigin(request({ origin: 'https://podbud.example.net', 'x-forwarded-host': 'podbud.example.net', 'x-forwarded-proto': 'https' }), null));
  checkWriteOrigin(request({ origin: 'http://127.0.0.1:8787' }), null);
  checkWriteOrigin(request({ origin: 'https://podbud.example.net' }), exactOrigin('https://podbud.example.net'));
  assert.throws(() => exactOrigin('https://podbud.example.net/'));
});

test('only bounded single byte ranges are relayed', () => {
  for (const range of ['bytes=1-2,4-5', 'items=1-2', 'bytes=9-3', 'bytes=-0', 'bytes=999999999999999999999-', 'bytes=0-9999999999']) rejects(() => mediaRange(range));
  assert.equal(mediaRange('bytes=0-1023'), 'bytes=0-1023');
  assert.equal(mediaRange('bytes=-4096'), 'bytes=-4096');
  assert.equal(mediaRange('bytes=1024-'), 'bytes=1024-');
});

test('RSS and Atom ingest public audio without rendering markup or external entities', () => {
  const rss = parseFeed(`<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>A show</title><description><![CDATA[<p>A description</p>]]></description><item><guid>ep-1</guid><title><![CDATA[<b>An episode</b>]]></title><enclosure url="https://cdn.example.net/one.mp3" type="audio/mpeg"/><itunes:duration>1:02:03</itunes:duration><pubDate>Wed, 23 Dec 2026 10:00:00 GMT</pubDate></item><item><guid>private</guid><enclosure url="http://127.0.0.1/secret.mp3" type="audio/mpeg"/></item><item><guid>not-audio</guid><enclosure url="https://cdn.example.net/file.html" type="text/html"/></item></channel></rss>`, 'https://podcasts.example.net/rss');
  assert.equal(rss.description, 'A description');
  assert.deepEqual(rss.episodes.map(episode => [episode.title, episode.duration, episode.published]), [['An episode', 3723, '2026-12-23T10:00:00.000Z']]);
  const atom = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><entry><id>one</id><title>Episode one</title><link rel="enclosure" href="audio/one.ogg" type="audio/ogg"/></entry></feed>', 'https://podcasts.example.net/feed.xml');
  assert.equal(atom.episodes[0].audio, 'https://podcasts.example.net/audio/one.ogg');
  const prefixed = parseFeed('<atom:feed xmlns:atom="http://www.w3.org/2005/Atom" xml:base="https://cdn.example.net/shows/"><atom:title>A namespaced show</atom:title><atom:entry><atom:id>one</atom:id><atom:title>Namespaced episode</atom:title><atom:link rel="enclosure" href="one.mp3" type="audio/mpeg"/></atom:entry></atom:feed>', 'https://podcasts.example.net/atom');
  assert.equal(prefixed.title, 'A namespaced show');
  assert.equal(prefixed.episodes[0].title, 'Namespaced episode');
  assert.equal(prefixed.episodes[0].audio, 'https://cdn.example.net/shows/one.mp3');
  assert.equal(durationSeconds('not a duration'), 0);
  rejects(() => parseFeed('<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><title>&x;</title></channel></rss>', 'https://podcasts.example.net/rss'));
  rejects(() => parseFeed('<html><body>Not RSS</body></html>', 'https://podcasts.example.net/rss'));
});
