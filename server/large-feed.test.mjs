import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, parseFeedStream } from './feeds.mjs';
import { MAX_FEED_BYTES } from './feed-stream.mjs';

const SOURCE = 'https://podcasts.example.net/feed.xml';
const DOCUMENT = 'https://cdn.example.net/show/feed.xml';
const header = '<rss version="2.0" xmlns:itunes="https://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Publisher show</title>';
const item = (id, description = 'An episode') => `<item><guid>${id}</guid><title>Episode ${id}</title><description><![CDATA[${description}]]></description><enclosure url="https://cdn.example.net/${id}.mp3" type="audio/mpeg"/><itunes:duration>42:03</itunes:duration></item>`;
async function* bytes(...parts) { for (const part of parts) yield Buffer.from(part); }

// Generate, consume and discard one publisher-sized item at a time; the test
// never constructs a complete large feed in memory either.
test('streams a 25 MiB publisher feed with useful bounded descriptions and late artwork', async () => {
  const description = '<p>Publisher episode notes. </p>'.repeat(1500);
  let transferred = 0;
  async function* publisher() {
    yield Buffer.from(header);
    for (let id = 0; id < 600; id++) {
      const chunk = Buffer.from(item(id, description));
      transferred += chunk.length;
      yield chunk;
    }
    yield Buffer.from('<itunes:image href="https://cdn.example.net/art.jpg"/></channel></rss>');
  }
  const feed = await parseFeedStream(publisher(), SOURCE, DOCUMENT);
  assert.ok(transferred > 24 * 1024 * 1024 && transferred < MAX_FEED_BYTES);
  assert.equal(feed.title, 'Publisher show');
  assert.equal(feed.episodes[599].title, 'Episode 599');
  assert.equal(feed.episodes[599].audio, 'https://cdn.example.net/599.mp3');
  assert.equal(feed.episodes[0].duration, 2523);
  assert.equal(feed.episodes[0].image, 'https://cdn.example.net/art.jpg');
  assert.equal(feed.episodes[599].image, 'https://cdn.example.net/art.jpg');
  assert.ok(feed.episodes.every(episode => episode.description.startsWith('Publisher episode notes.') && episode.description.length <= 4096));
});

test('large notes cannot consume the budget for later titles, GUIDs or duration', async () => {
  const notes = 'x'.repeat(96 * 1024);
  const xml = `${header}<item><description><![CDATA[${notes}]]></description><summary><![CDATA[${notes}]]></summary><title>A late title</title><guid>late-guid</guid><itunes:duration>1:23</itunes:duration><enclosure url="https://cdn.example.net/late.mp3" type="audio/mpeg"/></item></channel></rss>`;
  const feed = await parseFeedStream(bytes(xml), SOURCE);
  assert.equal(feed.episodes[0].title, 'A late title');
  assert.equal(feed.episodes[0].duration, 83);
  const short = parseFeed(`${header}<item><guid>late-guid</guid><enclosure url="https://cdn.example.net/late.mp3" type="audio/mpeg"/></item></channel></rss>`, SOURCE);
  assert.equal(feed.episodes[0].id, short.episodes[0].id);
});

test('validates trailing XML after the retained episode limit, without retaining its backlog', async () => {
  async function* backlog(malformed) {
    yield Buffer.from(header);
    for (let id = 0; id < 1002; id++) yield Buffer.from(item(id));
    yield Buffer.from(malformed ? '</wrong></rss>' : '</channel></rss>');
  }
  const feed = await parseFeedStream(backlog(false), SOURCE);
  assert.equal(feed.episodes.at(-1).title, 'Episode 999');
  assert.ok(!feed.episodes.some(episode => episode.title === 'Episode 1001'));
  await assert.rejects(parseFeedStream(backlog(true), SOURCE), { status: 502, code: 'FEED_INVALID' });
});

test('probes keep one audio sample, identify the final document URL, and stop consuming the source', async () => {
  let tailRead = false;
  async function* sample() {
    yield Buffer.from(header + item('sample'));
    tailRead = true;
    throw new Error('The remaining publisher backlog must not be read by a probe.');
  }
  const feed = await parseFeedStream(sample(), SOURCE, DOCUMENT, { probe: true });
  assert.equal(feed.url, SOURCE);
  assert.equal(feed.documentUrl, DOCUMENT);
  assert.equal(feed.complete, false);
  assert.equal(feed.episodes[0].audio, 'https://cdn.example.net/sample.mp3');
  assert.equal(tailRead, false);
  const complete = await parseFeedStream(bytes(header + item('one') + item('two') + '</channel></rss>'), SOURCE, DOCUMENT, { probe: true });
  assert.deepEqual(complete.episodes.map(episode => episode.title), ['Episode one']);
  assert.equal(complete.complete, true);
});

test('discards an RSS website trailer only after a fully validated root', async () => {
  const valid = header + item('episode').replace('Episode episode', 'Episode café 🎧') + '</channel></rss>\n';
  const trailer = '<!DOCTYPE html>\n<html><script>do not parse this</script></html>';
  async function* split(value) { for (const byte of Buffer.from(value)) yield Buffer.of(byte); }
  const options = { allowHtmlTrailer: true };
  const feed = await parseFeedStream(split(valid + trailer), SOURCE, DOCUMENT, options);
  assert.deepEqual(feed.episodes.map(e=>e.title), ['Episode café 🎧']);
  await assert.rejects(parseFeedStream(split(valid + trailer), SOURCE, DOCUMENT), { code: 'FEED_INVALID' });
  await assert.rejects(parseFeedStream(split(header + trailer), SOURCE, DOCUMENT, options), { code: 'FEED_INVALID' });
  await assert.rejects(parseFeedStream(split(valid + '<unrelated/>'), SOURCE, DOCUMENT, options), { code: 'FEED_INVALID' });
});
test('probe exhaustion is distinguishable from malformed XML and the full-feed byte cap', async () => {
  async function* noSample() {
    yield Buffer.from(header);
    const comment = Buffer.from(`<!--${'x'.repeat(32 * 1024)}-->`);
    for (let index = 0; index < 34; index++) yield comment;
  }
  await assert.rejects(parseFeedStream(noSample(), SOURCE, DOCUMENT, { probe: true }), { status: 502, code: 'FEED_PROBE_LIMIT' });
  assert.throws(() => parseFeed('x'.repeat(MAX_FEED_BYTES + 1), SOURCE), { status: 502, code: 'FEED_TOO_LARGE' });
  assert.throws(() => parseFeed('<html/>', SOURCE), { status: 502, code: 'FEED_INVALID' });
});

test('bounds individual XML tokens, attributes and depth even across chunk boundaries', async () => {
  const oversized = 'x'.repeat(257 * 1024);
  for (const xml of [
    `${header}<description><![CDATA[${oversized}]]></description></channel></rss>`,
    `${header}<!--${oversized}--></channel></rss>`,
    `${header}<description>${oversized}</description></channel></rss>`,
    `${header}<link href="${'x'.repeat(17 * 1024)}"/></channel></rss>`,
    `${header}${'<nested>'.repeat(64)}${'</nested>'.repeat(64)}</channel></rss>`,
    '<!DOCTYPE rss [<!ENTITY x "unsafe">]><rss><channel><title>&x;</title></channel></rss>',
  ]) {
    async function* split() { for (let offset = 0; offset < xml.length; offset += 997) yield Buffer.from(xml.slice(offset, offset + 997)); }
    await assert.rejects(parseFeedStream(split(), SOURCE), { status: 502, code: 'FEED_INVALID' });
  }
});

test('decodes split UTF-8 and XML delimiters without losing Atom base URLs or XHTML text', async () => {
  const xml = '<a:feed xmlns:a="http://www.w3.org/2005/Atom" xml:base="https://cdn.example.net/show/"><a:title>A café 🎧</a:title><a:entry xml:base="episodes/"><a:id>unicode</a:id><a:title>Listen 🎙</a:title><a:summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>First paragraph.</p><p>Second paragraph.</p><script>do not retain this</script></div></a:summary><a:link rel="alternate" href="https://podcasts.example.net/episode"/><a:link rel="enclosure" href="one.mp3" type="audio/mpeg"/></a:entry></a:feed>';
  const encoded = Buffer.from(xml);
  async function* split() { for (let index = 0; index < encoded.length; index++) yield encoded.subarray(index, index + 1); }
  const feed = await parseFeedStream(split(), SOURCE);
  assert.equal(feed.title, 'A café 🎧');
  assert.equal(feed.episodes[0].title, 'Listen 🎙');
  assert.equal(feed.episodes[0].audio, 'https://cdn.example.net/show/episodes/one.mp3');
  assert.equal(feed.episodes[0].description, 'First paragraph. Second paragraph.');
});
