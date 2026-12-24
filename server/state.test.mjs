import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.mjs';

function library(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  store.ingest({
    id: 'feed', url: 'https://podcasts.example.net/feed.xml', title: 'A show', description: '', image: '',
    episodes: ['a', 'b', 'c'].map(id => ({ id, title: id, description: '', image: '', audio: `https://cdn.example.net/${id}.mp3`, audioType: 'audio/mpeg', duration: 100, published: '2026-01-01T00:00:00.000Z' })),
  });
  return store;
}
const progress = (id, updatedAt, position, played = false) => ({ type: 'progress', id, updatedAt, position, duration: 100, played });

test('newest progress wins, duplicates cannot roll it back, and newer deliberate rewinds work', t => {
  const store = library(t);
  store.apply({ actions: [progress('a', 2000, 90, true)] }, 10_000);
  const stale = store.apply({ actions: [progress('a', 1000, 5), progress('a', 2000, 10), progress('b', 500, 20)] }, 10_000);
  assert.deepEqual(stale.progress.a, { position: 90, duration: 100, played: true, updatedAt: 2000 });
  assert.equal(stale.progress.b.position, 20);
  const replay = store.apply({ actions: [progress('a', 3000, 0)] }, 10_000);
  assert.deepEqual(replay.progress.a, { position: 0, duration: 100, played: false, updatedAt: 3000 });
});

test('a stale offline current selection cannot overwrite the newer resume episode', t => {
  const store = library(t);
  store.apply({ actions: [{ type: 'current', id: 'b', updatedAt: 2000 }] }, 10_000);
  assert.equal(store.apply({ actions: [{ type: 'current', id: 'a', updatedAt: 1000 }] }, 10_000).currentId, 'b');
  assert.equal(store.state().currentUpdatedAt, 2000);
  assert.equal(store.apply({ actions: [{ type: 'current', id: null, updatedAt: 3000 }] }, 10_000).currentId, null);
  assert.equal(store.apply({ actions: [{ type: 'current', id: 'a' }] }, 10_000).currentId, 'a');
});

test('action batches retain order and roll back all writes on a missing entity', t => {
  const store = library(t);
  const state = store.apply({ actions: [{ type: 'enqueue', id: 'a' }, { type: 'enqueue', id: 'b' }, { type: 'dequeue', id: 'a' }, { type: 'enqueue', id: 'a' }] });
  assert.deepEqual(state.queue, ['b', 'a']);
  assert.throws(() => store.apply({ actions: [{ type: 'favorite', id: 'a', value: true }, { type: 'settings', value: { speed: 1.6 } }, { type: 'enqueue', id: 'missing' }] }), { status: 404 });
  assert.deepEqual(store.state(), state);
});

test('stale queue reorders preserve concurrent enqueues and cannot resurrect dequeues', t => {
  const store = library(t);
  store.apply({ actions: [{ type: 'enqueue', id: 'a' }, { type: 'enqueue', id: 'b' }, { type: 'enqueue', id: 'c' }, { type: 'dequeue', id: 'b' }] });
  const reordered = store.apply({ actions: [{ type: 'queueOrder', ids: ['b', 'a'] }] });
  assert.deepEqual(reordered.queue, ['a', 'c']);
});

test('partial settings and unfollow/refollow preserve unrelated listening data', t => {
  const store = library(t);
  store.apply({ actions: [progress('a', 1000, 30), { type: 'favorite', id: 'a', value: true }, { type: 'settings', value: { speed: 1.4 } }, { type: 'settings', value: { cleanup: true } }, { type: 'pin', id: 'feed', value: true }] });
  const hidden = store.apply({ actions: [{ type: 'followState', id: 'feed', value: false }] });
  assert.deepEqual(hidden.feeds, []);
  assert.deepEqual(hidden.favorites, ['a']);
  assert.equal(hidden.progress.a.position, 30);
  assert.equal(hidden.episodes.find(episode => episode.id === 'a').audio, 'https://cdn.example.net/a.mp3');
  assert.deepEqual(hidden.settings, { speed: 1.4, back: 30, forward: 30, cleanup: true });
  const restored = store.apply({ actions: [{ type: 'followState', id: 'feed', value: true }] });
  assert.equal(restored.feeds[0].pinned, true);
  assert.equal(restored.progress.a.position, 30);
});
