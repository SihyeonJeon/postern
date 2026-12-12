import { DatabaseSync } from 'node:sqlite';
import type { OutboundAction, Event, Json } from './types.ts';

export type ChatState = {
  value: Json;
  group: boolean | null;
  watermark: number;
  started: string[];
  revisions: Record<string, number>;
};
export type Job = {
  id: string;
  event: Event;
  availableAt: number;
  receivedAt: number;
  ackAt?: number;
  acceptedAt?: number;
  plan?: OutboundAction[];
  nextState?: ChatState;
  cursor: number;
  attempts: number;
  dispatching: boolean;
};
export type Turn = Pick<Job, 'receivedAt' | 'ackAt' | 'acceptedAt'> & {
  kind: Event['kind'];
  group: boolean | null;
  outcome: 'complete' | 'stale' | 'failed' | 'uncertain';
  input?: string;
  replies: string[];
};

export interface Store {
  enqueue(job: Job, keys: string[]): boolean;
  save(job: Job): void;
  pending(limit: number, now: number): Job[];
  state(chat: string): ChatState;
  complete(job: Job, turn: Turn): void;
  turns(limit: number): Turn[];
  reserve(pairs: string[], now: number): number;
  block(pairs: string[], until: number): void;
  close(): void;
}

export class SQLiteStore implements Store {
  private db: DatabaseSync;
  private owner?: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') {
      const owner = new DatabaseSync(`${path}.worker`);
      try { owner.exec('BEGIN EXCLUSIVE'); }
      catch {
        owner.close();
        throw new Error('The SQLite queue already has a worker');
      }
      this.owner = owner;
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 2000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS seen_expiry ON seen(expires);
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, chat TEXT NOT NULL, occurred INTEGER NOT NULL,
        available INTEGER NOT NULL, value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS jobs_chat ON jobs(chat, occurred, id);
      CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS turns (seq INTEGER PRIMARY KEY, received INTEGER NOT NULL, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS turns_recent ON turns(received DESC, seq DESC);
      CREATE TABLE IF NOT EXISTS sends (pair TEXT NOT NULL, sent INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS sends_pair ON sends(pair, sent);
      CREATE INDEX IF NOT EXISTS sends_expiry ON sends(sent);
      CREATE TABLE IF NOT EXISTS cooldown (pair TEXT PRIMARY KEY, until_ms INTEGER NOT NULL);
    `);
  }

  private transaction<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  enqueue(job: Job, keys: string[]) {
    return this.transaction(() => {
      this.db.prepare('DELETE FROM seen WHERE expires <= ?').run(job.receivedAt);
      const exists = this.db.prepare('SELECT 1 FROM seen WHERE key = ?');
      const duplicate = keys.some(key => exists.get(key)) ||
        Boolean(this.db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(job.id));
      const insert = this.db.prepare('INSERT OR IGNORE INTO seen VALUES (?, ?)');
      for (const key of keys) insert.run(key, job.receivedAt + 86_400_000);
      if (duplicate) return false;
      this.db.prepare('INSERT INTO jobs VALUES (?, ?, ?, ?, ?)')
        .run(job.id, job.event.chat.id, job.event.occurredAt, job.availableAt, JSON.stringify(job));
      return true;
    });
  }

  save(job: Job) {
    this.db.prepare('UPDATE jobs SET available = ?, value = ? WHERE id = ?')
      .run(job.availableAt, JSON.stringify(job), job.id);
  }

  pending(limit: number, now: number) {
    const rows = this.db.prepare(`
      SELECT job.value FROM jobs job
      WHERE job.available <= ? AND NOT EXISTS (
        SELECT 1 FROM jobs earlier WHERE earlier.chat = job.chat AND (
          (json_type(earlier.value, '$.plan') IS NULL, earlier.occurred, earlier.id)
          < (json_type(job.value, '$.plan') IS NULL, job.occurred, job.id)
        )
      )
      ORDER BY job.available, job.occurred, job.id LIMIT ?
    `).all(now, limit);
    return rows.map(row => JSON.parse(String(row.value)) as Job);
  }

  state(chat: string): ChatState {
    const row = this.db.prepare('SELECT value FROM chats WHERE id = ?').get(chat);
    return row ? JSON.parse(String(row.value)) : { value: null, group: null, watermark: 0, started: [], revisions: {} };
  }

  complete(job: Job, turn: Turn) {
    this.transaction(() => {
      if (job.nextState) {
        this.db.prepare('INSERT INTO chats VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
          .run(job.event.chat.id, JSON.stringify(job.nextState));
      }
      this.db.prepare('INSERT INTO turns(received, value) VALUES (?, ?)').run(turn.receivedAt, JSON.stringify(turn));
      this.db.prepare(`DELETE FROM turns WHERE seq IN (
        SELECT seq FROM turns ORDER BY received DESC, seq DESC LIMIT -1 OFFSET 500
      )`).run();
      this.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
    });
  }

  turns(limit: number) {
    return this.db.prepare('SELECT value FROM turns ORDER BY received DESC, seq DESC LIMIT ?').all(limit)
      .map(row => JSON.parse(String(row.value)) as Turn);
  }

  reserve(pairs: string[], now: number) {
    return this.transaction(() => {
      this.db.prepare('DELETE FROM sends WHERE sent <= ?').run(now - 60_000);
      const tally = this.db.prepare('SELECT count(*) AS count, min(sent) AS oldest FROM sends WHERE pair = ?');
      this.db.prepare('DELETE FROM cooldown WHERE until_ms <= ?').run(now);
      const cooldown = this.db.prepare('SELECT until_ms FROM cooldown WHERE pair = ?');
      let readyAt = now;
      for (const pair of pairs) {
        const row = tally.get(pair)!;
        if (Number(row.count) >= 30) readyAt = Math.max(readyAt, Number(row.oldest) + 60_000);
        readyAt = Math.max(readyAt, Number(cooldown.get(pair)?.until_ms ?? 0));
      }
      if (readyAt === now) {
        const add = this.db.prepare('INSERT INTO sends VALUES (?, ?)');
        for (const pair of pairs) add.run(pair, now);
      }
      return readyAt;
    });
  }

  block(pairs: string[], until: number) {
    this.transaction(() => {
      const write = this.db.prepare(`INSERT INTO cooldown VALUES (?, ?)
        ON CONFLICT(pair) DO UPDATE SET until_ms = max(until_ms, excluded.until_ms)`);
      for (const pair of pairs) write.run(pair, until);
    });
  }

  close() {
    this.db.close();
    this.owner?.close();
  }
}

export class MemoryStore extends SQLiteStore {
  constructor() { super(':memory:'); }
}
