import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { HttpError, validateActions } from './input.mjs';

export const DEFAULT_SETTINGS = Object.freeze({ speed: 1.3, back: 30, forward: 30, cleanup: false });
export const stableId = value => createHash('sha256').update(value).digest('hex').slice(0, 32);

export class Store {
  constructor(filename) {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS feeds (
        id TEXT PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
        description TEXT NOT NULL, image TEXT NOT NULL, followed INTEGER NOT NULL DEFAULT 1,
        pinned INTEGER NOT NULL DEFAULT 0, refreshedAt INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS episodes (
        id TEXT PRIMARY KEY, feedId TEXT NOT NULL REFERENCES feeds(id),
        title TEXT NOT NULL, description TEXT NOT NULL, image TEXT NOT NULL,
        audio TEXT NOT NULL, audioType TEXT NOT NULL, duration REAL NOT NULL, published TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS episodes_feed ON episodes(feedId);
      CREATE TABLE IF NOT EXISTS queue (id TEXT PRIMARY KEY REFERENCES episodes(id), position INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS favorites (id TEXT PRIMARY KEY REFERENCES episodes(id));
      CREATE TABLE IF NOT EXISTS progress (
        id TEXT PRIMARY KEY REFERENCES episodes(id), position REAL NOT NULL,
        duration REAL NOT NULL, played INTEGER NOT NULL, updatedAt REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.statements = new Map();
  }

  statement(sql) {
    if (!this.statements.has(sql)) this.statements.set(sql, this.db.prepare(sql));
    return this.statements.get(sql);
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  preference(key, fallback) {
    const row = this.statement('SELECT value FROM preferences WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }

  setPreference(key, value) {
    this.statement('INSERT INTO preferences(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  state() {
    const feeds = this.statement('SELECT id, title, description, image, url, pinned FROM feeds WHERE followed = 1 ORDER BY pinned DESC, title COLLATE NOCASE').all().map(row => ({ ...row, pinned: Boolean(row.pinned) }));
    const episodes = this.statement('SELECT e.id, e.feedId, f.title AS show, e.title, e.description, e.image, e.audio, e.duration, e.published FROM episodes e JOIN feeds f ON e.feedId = f.id ORDER BY e.published DESC, e.id').all();
    const progress = Object.fromEntries(this.statement('SELECT * FROM progress').all().map(({ id, ...row }) => [id, { ...row, played: Boolean(row.played) }]));
    return {
      feeds, episodes,
      currentId: this.preference('currentId', null),
      currentUpdatedAt: this.preference('currentUpdatedAt', 0),
      queue: this.statement('SELECT id FROM queue ORDER BY position').all().map(row => row.id),
      favorites: this.statement('SELECT id FROM favorites ORDER BY rowid').all().map(row => row.id),
      progress,
      settings: { ...DEFAULT_SETTINGS, ...this.preference('settings', {}) },
    };
  }

  requireEpisode(id) {
    if (!this.statement('SELECT 1 FROM episodes WHERE id = ?').get(id)) throw new HttpError(404, 'Episode not found.');
  }

  requireFeed(id) {
    if (!this.statement('SELECT 1 FROM feeds WHERE id = ?').get(id)) throw new HttpError(404, 'Feed not found.');
  }

  apply(body, now = Date.now()) {
    const actions = validateActions(body, now);
    this.transaction(() => {
      for (const action of actions) {
        switch (action.type) {
          case 'current':
            if (action.id !== null) this.requireEpisode(action.id);
            if (action.updatedAt > this.preference('currentUpdatedAt', -1)) {
              this.setPreference('currentId', action.id);
              this.setPreference('currentUpdatedAt', action.updatedAt);
            }
            break;
          case 'progress':
            this.requireEpisode(action.id);
            this.statement(`INSERT INTO progress (id, position, duration, played, updatedAt) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET position = excluded.position, duration = excluded.duration,
              played = excluded.played, updatedAt = excluded.updatedAt WHERE excluded.updatedAt > progress.updatedAt`)
              .run(action.id, action.position, action.duration, Number(action.played), action.updatedAt);
            break;
          case 'enqueue':
            this.requireEpisode(action.id);
            if (this.statement('SELECT COUNT(*) AS count FROM queue').get().count >= 2000 && !this.statement('SELECT 1 FROM queue WHERE id = ?').get(action.id)) throw new HttpError(400, 'The queue is full.');
            this.statement('INSERT OR IGNORE INTO queue(id, position) SELECT ?, COALESCE(MAX(position), -1) + 1 FROM queue').run(action.id);
            break;
          case 'dequeue':
            this.requireEpisode(action.id);
            this.statement('DELETE FROM queue WHERE id = ?').run(action.id);
            break;
          case 'queueOrder': {
            action.ids.forEach(id => this.requireEpisode(id));
            const existing = this.statement('SELECT id FROM queue ORDER BY position').all().map(row => row.id);
            const queued = new Set(existing), requested = new Set(action.ids);
            // Reordering a stale snapshot cannot resurrect a removed episode or
            // erase a concurrent enqueue from another device.
            const ordered = [...action.ids.filter(id => queued.has(id)), ...existing.filter(id => !requested.has(id))];
            ordered.forEach((id, index) => this.statement('UPDATE queue SET position = ? WHERE id = ?').run(index, id));
            break;
          }
          case 'favorite':
            this.requireEpisode(action.id);
            if (action.value) this.statement('INSERT OR IGNORE INTO favorites(id) VALUES (?)').run(action.id);
            else this.statement('DELETE FROM favorites WHERE id = ?').run(action.id);
            break;
          case 'settings':
            this.setPreference('settings', { ...this.preference('settings', {}), ...action.value });
            break;
          case 'pin': case 'followState':
            this.requireFeed(action.id);
            this.statement(action.type === 'pin' ? 'UPDATE feeds SET pinned = ? WHERE id = ?' : 'UPDATE feeds SET followed = ? WHERE id = ?').run(Number(action.value), action.id);
            break;
        }
      }
    });
    return this.state();
  }

  ingest(feed, { follow = false } = {}) {
    this.transaction(() => {
      const existing = this.statement('SELECT 1 FROM feeds WHERE id = ?').get(feed.id);
      if (!existing && this.statement('SELECT COUNT(*) AS count FROM feeds').get().count >= 300) throw new HttpError(400, 'The library has reached its 300-source limit.');
      this.statement(`INSERT INTO feeds(id, url, title, description, image, followed, refreshedAt) VALUES (?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description,
        image = excluded.image, refreshedAt = excluded.refreshedAt, followed = CASE WHEN ? THEN 1 ELSE feeds.followed END`)
        .run(feed.id, feed.url, feed.title, feed.description, feed.image, Date.now(), Number(follow));
      for (const episode of feed.episodes) {
        this.statement(`INSERT INTO episodes(id, feedId, title, description, image, audio, audioType, duration, published) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description,
          image = excluded.image, audio = excluded.audio, audioType = excluded.audioType,
          duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE episodes.duration END, published = excluded.published`)
          .run(episode.id, feed.id, episode.title, episode.description, episode.image, episode.audio, episode.audioType, episode.duration, episode.published);
      }
    });
  }

  sources() { return this.statement('SELECT id, url FROM feeds WHERE followed = 1 ORDER BY refreshedAt').all(); }
  enclosure(id) { return this.statement('SELECT audio, audioType FROM episodes WHERE id = ?').get(id); }
  close() { this.db.close(); }
}
