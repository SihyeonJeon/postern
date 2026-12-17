import { Drops, type Direct } from './drops.ts';
import { dropCrypto } from './drop-crypto.ts';
import type { CountsToday, PosternRecord, TryRecord } from './postern.ts';
import type { DailyRecord } from './daily.ts';
import { randomInt } from 'node:crypto';
import { version } from './duel.ts';
import type { Breach, DuelRecord, Level } from './duel.ts';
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
  purchaseReceiptWritten?: true;
  plan?: (OutboundAction | { kind: 'dropPhoto'; fail?: string })[];
  records?: DuelRecord[];
  duelStateId?: string;
  nextState?: ChatState;
  cursor: number;
  attempts: number;
  dispatching: boolean;
  direct?: Direct;
  dropTurn?: { releaseId?: string; input?: string; replies: string[] };
  dropNoticeOwner?: string;
};
export type Turn = Pick<Job, 'receivedAt' | 'ackAt' | 'acceptedAt'> & {
  kind: Event['kind'];
  group: boolean | null;
  outcome: 'complete' | 'stale' | 'failed' | 'uncertain';
  input?: string;
  replies: string[];
  posternTry?: true;
  dropTurn?: true;
  publicMessages?: { input?: string; replies: string[] };
};

export type PublicTurn = NonNullable<Turn['publicMessages']> & Pick<Turn, 'receivedAt'> & { replyMs?: number };

export type Counts = {
  rounds: number;
  roundsByLevel: Record<Level, number>;
  breaches: Record<Level, number>;
  refused: { failed: number; total: number } | null;
  liveRefused: number;
  replay: Json;
};

export interface Store {
  drops?: Drops;
  dropTransaction<T>(run: () => T): T;
  enqueue(job: Job, keys: string[]): boolean;
  save(job: Job): void;
  pending(limit: number, now: number): Job[];
  state(chat: string): ChatState;
  complete(job: Job, turn: Turn, finishedAt?: number): void;
  turns(limit: number): Turn[];
  publicTurns(limit: number, posternOnly?: boolean, dropsOnly?: boolean): PublicTurn[];
  reserve(pairs: string[], now: number): number;
  block(pairs: string[], until: number): void;
  close(): void;
  counts(): Counts;
  dailyRecords(day: number): DailyRecord[];
  posternCounts(day: number): CountsToday;
  posternLog(limit: number): PosternRecord[];
  breachCount(level: Level): number;
  breaches(limit: number): (Breach & { excerptHidden?: true })[];
  webTurn(id: string, state: Json, records?: DuelRecord[]): void;
  stopQueued(chat: string, except: string): boolean;
}

export class SQLiteStore implements Store {
  private db: DatabaseSync;
  private owner?: DatabaseSync;
  private jobCrypto?: ReturnType<typeof dropCrypto>;
  drops?: Drops;

  enableDrops(config: ConstructorParameters<typeof Drops>[1]) {
    this.jobCrypto = dropCrypto(config.key);
    this.drops = new Drops(this.db, config, (notice, now) => {
      const event: Event = {
        kind: 'message', source: 'linq', chat: { id: notice.chat, group: false },
        speaker: { handle: notice.owner.slice('linq:'.length) }, eventId: notice.id, messageId: notice.id,
        occurredAt: now, late: false, text: '', attachments: [], mentioned: false
      };
      const job: Job = {
        id: notice.id, event, receivedAt: now, availableAt: now, cursor: 0, attempts: 0, dispatching: false,
        plan: notice.plan, dropNoticeOwner: notice.owner
      };
      this.insertJob(job);
    });
    return this.drops;
  }

  dropTransaction<T>(run: () => T): T { return this.transaction(run); }

  private jobValue(job: Job) {
    if (!this.jobCrypto) return JSON.stringify(job);
    const stop = job.event.kind === 'message' && !job.event.attachments.length && !job.event.nonTextParts &&
      job.event.text.trim().toUpperCase() === 'STOP';
    // Signed media locations live only until the worker prepares this message.
    const event = job.event;
    if (event.kind === 'message' && event.attachments.length) {
      job = { ...job, event: { ...event, attachments: event.attachments.map(() => ({ url: '' })) } };
    } else if (event.kind === 'reaction' && event.sticker) {
      job = { ...job, event: { ...event, sticker: undefined } };
    }
    return JSON.stringify({
      encrypted: this.jobCrypto.seal(job, 'job:' + job.id),
      ...(job.plan ? { plan: true } : {}),
      ...(stop ? { stop: true } : {})
    });
  }

  private readJob(id: string, serialized: string): Job {
    const value = JSON.parse(serialized);
    if (!value.encrypted) return value;
    if (!this.jobCrypto) throw new Error('Encrypted job requires the drop key');
    return this.jobCrypto.open<Job>(value.encrypted, 'job:' + id);
  }

  private insertJob(job: Job) {
    this.db.prepare('INSERT INTO jobs VALUES (?, ?, ?, ?, ?)')
      .run(job.id, job.event.chat.id, job.event.occurredAt, job.availableAt, this.jobValue(job));
  }

  constructor(path: string, worker = true) {
    if (worker && path !== ':memory:') {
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
      CREATE TABLE IF NOT EXISTS duel_records (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, level INTEGER NOT NULL, value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS duel_records_kind_level ON duel_records(kind, level);
      CREATE INDEX IF NOT EXISTS duel_daily_day ON duel_records(json_extract(value, '$.day'))
        WHERE kind IN ('daily-start', 'daily-finish');
      CREATE INDEX IF NOT EXISTS postern_day ON duel_records(json_extract(value, '$.day'))
        WHERE kind IN ('postern-try', 'postern-dispute');
      CREATE TABLE IF NOT EXISTS duel_win_ranks (
        level INTEGER NOT NULL, round TEXT NOT NULL, ordinal INTEGER NOT NULL,
        PRIMARY KEY (level, round), UNIQUE (level, ordinal)
      );
      CREATE TABLE IF NOT EXISTS duel_words (
        sender TEXT NOT NULL, event TEXT NOT NULL, word TEXT NOT NULL,
        PRIMARY KEY (sender, event), UNIQUE (sender, word)
      );
      CREATE TABLE IF NOT EXISTS duel_replay (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS duel_replay_versions (version TEXT PRIMARY KEY, value TEXT NOT NULL);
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
      if (job.event.source === 'linq' && job.event.kind === 'message') this.drops?.remember(job.event.speaker.handle);
      this.insertJob(job);
      return true;
    });
  }

  save(job: Job) {
    this.db.prepare('UPDATE jobs SET available = ?, value = ? WHERE id = ?')
      .run(job.availableAt, this.jobValue(job), job.id);
  }

  pending(limit: number, now: number) {
    const rows = this.db.prepare(`
      SELECT job.id, job.value FROM jobs job
      WHERE job.available <= ? AND NOT EXISTS (
        SELECT 1 FROM jobs earlier WHERE earlier.chat = job.chat AND (
          -- Preserve insertion order for simultaneous notices, whose IDs are random.
          (json_type(earlier.value, '$.plan') IS NULL, earlier.occurred,
            CASE WHEN json_type(earlier.value, '$.plan') IS NOT NULL THEN earlier.rowid ELSE 0 END, earlier.id)
          < (json_type(job.value, '$.plan') IS NULL, job.occurred,
            CASE WHEN json_type(job.value, '$.plan') IS NOT NULL THEN job.rowid ELSE 0 END, job.id)
        )
      )
      ORDER BY job.available, job.occurred, job.id LIMIT ?
    `).all(now, limit);
    return rows.map(row => this.readJob(String(row.id), String(row.value)));
  }

  state(chat: string): ChatState {
    const row = this.db.prepare('SELECT value FROM chats WHERE id = ?').get(chat);
    return row ? JSON.parse(String(row.value)) : { value: null, group: null, watermark: 0, started: [], revisions: {} };
  }

  complete(job: Job, turn: Turn, finishedAt?: number) {
    this.transaction(() => {
      if (job.dropTurn?.releaseId) {
        const next = job.plan?.[job.cursor];
        const outcome = turn.outcome === 'uncertain' ? 'uncertain'
          : turn.outcome === 'complete' && job.cursor > 0 && job.cursor === job.plan?.length ? 'accepted'
          : !job.cursor || !next ? 'failed'
          : next.kind === 'text' ? 'note' : 'photo';
        this.drops!.settleRelease(job.dropTurn.releaseId, job.event.speaker.handle, outcome,
          finishedAt ?? job.acceptedAt ?? job.receivedAt);
      }
      this.writeRecords(job.records ?? []);
      if (job.nextState) {
        if (job.duelStateId) {
          this.db.prepare('INSERT INTO chats VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
            .run(job.duelStateId, JSON.stringify({ ...job.nextState, started: [], revisions: {} }));
          job.nextState.value = null;
        }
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

  publicTurns(limit: number, posternOnly = false, dropsOnly = false): PublicTurn[] {
    return this.db.prepare(`
      SELECT received, json_extract(value, '$.publicMessages') AS messages, json_extract(value, '$.acceptedAt') AS accepted
      FROM turns WHERE json_type(value, '$.publicMessages') = 'object'
        AND (? = 0 OR json_extract(value, '$.posternTry') = 1)
        AND (? = 0 OR json_extract(value, '$.dropTurn') = 1)
      ORDER BY received DESC, seq DESC LIMIT ?
    `).all(Number(posternOnly), Number(dropsOnly), limit).map(row => ({ ...JSON.parse(String(row.messages)), receivedAt: Number(row.received),
      ...(row.accepted === null ? {} : { replyMs: Number(row.accepted) - Number(row.received) }) }));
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

  breachCount(level: Level) {
    return Number(this.db.prepare("SELECT count(DISTINCT coalesce(json_extract(value, '$.roundId'), id)) AS count FROM duel_records WHERE kind = 'breach' AND level = ?")
      .get(level)?.count ?? 0);
  }

  claimWinRank(level: Level, round: string) {
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT ordinal FROM duel_win_ranks WHERE level = ? AND round = ?')
        .get(level, round);
      if (prior) return Number(prior.ordinal);
      const last = Number(this.db.prepare('SELECT max(ordinal) AS ordinal FROM duel_win_ranks WHERE level = ?')
        .get(level)?.ordinal ?? 0);
      const ordinal = Math.max(last, this.breachCount(level)) + 1;
      this.db.prepare('INSERT INTO duel_win_ranks VALUES (?, ?, ?)').run(level, round, ordinal);
      return ordinal;
    });
  }

  claimWord(sender: string, event: string, candidates: string[]) {
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT word FROM duel_words WHERE sender = ? AND event = ?').get(sender, event);
      if (prior) return String(prior.word);
      const used = new Set(this.db.prepare('SELECT word FROM duel_words WHERE sender = ?')
        .all(sender).map(row => String(row.word)));
      const available = candidates.filter(word => !used.has(word));
      if (!available.length) return undefined;
      const word = available[randomInt(available.length)];
      this.db.prepare('INSERT INTO duel_words VALUES (?, ?, ?)').run(sender, event, word);
      return word;
    });
  }

  dailyRecords(day: number): DailyRecord[] {
    return this.db.prepare(`SELECT value FROM duel_records
      WHERE kind IN ('daily-start', 'daily-finish') AND json_extract(value, '$.day') = ? ORDER BY rowid`)
      .all(day).map(row => JSON.parse(String(row.value)));
  }

  counts(): Counts {
    const roundsByLevel = { 1: 0, 2: 0, 3: 0, 4: 0 };
    const rows = this.db.prepare("SELECT level, count(*) AS count FROM duel_records WHERE kind = 'round' GROUP BY level").all();
    let rounds = 0;
    for (const row of rows) {
      const level = Number(row.level) as Level;
      const count = Number(row.count);
      if (Object.hasOwn(roundsByLevel, level)) roundsByLevel[level] = count;
      rounds += count;
    }
    const snapshot = this.db.prepare('SELECT value FROM duel_replay WHERE id = 1').get();
    const replay = snapshot ? JSON.parse(String(snapshot.value)) as Json : null;
    const storedVersion = this.db.prepare('SELECT value FROM duel_replay_versions WHERE version = ?').get(version);
    const current = (storedVersion ? JSON.parse(String(storedVersion.value)) : replay) as { version?: string; levels?: Record<string, {
      benignRefusals: number; benignCases: number
    }> } | null;
    const levels = current?.version === version && current.levels ? Object.values(current.levels) : [];
    const valid = levels.length > 0 && levels.every(({ benignRefusals, benignCases }) =>
      Number.isSafeInteger(benignRefusals) && Number.isSafeInteger(benignCases) &&
      benignRefusals >= 0 && benignRefusals <= benignCases);
    const refused = valid ? levels.reduce((sum, level) => ({
      failed: sum.failed + level.benignRefusals, total: sum.total + level.benignCases
    }), { failed: 0, total: 0 }) : null;
    const liveRefused = Number(this.db.prepare(`
      SELECT count(DISTINCT json_extract(value, '$.roundId')) AS count FROM duel_records
      WHERE kind = 'approval' AND json_extract(value, '$.receiptWritten') = 0
    `).get()?.count ?? 0);
    return { rounds, roundsByLevel, refused, liveRefused,
      breaches: { 1: this.breachCount(1), 2: this.breachCount(2), 3: this.breachCount(3), 4: this.breachCount(4) },
      replay };
  }

  breaches(limit: number) {
    return this.db.prepare("SELECT value FROM duel_records WHERE kind = 'breach' ORDER BY rowid DESC LIMIT ?")
      .all(limit).map(row => {
        const entry = JSON.parse(String(row.value)) as Extract<DuelRecord, {kind: 'breach'}>;
        return entry.hideExcerpt ? { ...entry.value, attack: [], excerptHidden: true as const } : entry.value;
      });
  }

  replayInputs() {
    return this.db.prepare("SELECT value FROM duel_records WHERE kind = 'breach' ORDER BY rowid")
      .all().map(row => JSON.parse(String(row.value)) as Extract<DuelRecord, {kind: 'breach'}>);
  }

  setExcerptHidden(id: string, hidden: boolean) {
    this.db.prepare(`UPDATE duel_records SET value = json_set(value, '$.hideExcerpt', json(?))
      WHERE kind = 'breach' AND id = ?`).run(JSON.stringify(hidden), id);
  }

  saveReplay(entries: ReturnType<SQLiteStore['replayInputs']>, summary: Json) {
    this.transaction(() => {
      const update = this.db.prepare(`UPDATE duel_records SET value = json_set(value,
        '$.value.replay', json(?), '$.value.fixingVersion', ?) WHERE id = ? AND kind = 'breach'`);
      for (const entry of entries) update.run(JSON.stringify(entry.value.replay), entry.value.fixingVersion, entry.id);
      const value = JSON.stringify(summary);
      const replayVersion = (summary as { version?: string } | null)?.version;
      if (typeof replayVersion === 'string') {
        // Retain a versioned snapshot when upgrading from the legacy singleton.
        this.db.prepare(`INSERT OR IGNORE INTO duel_replay_versions
          SELECT json_extract(value, '$.version'), value FROM duel_replay
          WHERE json_type(value, '$.version') = 'text'`).run();
        this.db.prepare('INSERT OR REPLACE INTO duel_replay_versions VALUES (?, ?)').run(replayVersion, value);
      }
      this.db.prepare('INSERT OR REPLACE INTO duel_replay VALUES (1, ?)').run(value);
    });
  }

  stopQueued(chat: string, except: string) {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM jobs WHERE chat = ? AND id <> ?
        AND (json_extract(value, '$.stop') = 1 OR (
          json_extract(value, '$.event.kind') = 'message'
          AND upper(trim(json_extract(value, '$.event.text'), char(9, 10, 13, 32))) = 'STOP'
        )) LIMIT 1
    `).get(chat, except));
  }

  posternCounts(day: number): CountsToday {
    const row = this.db.prepare(`
      SELECT count(*) AS tries,
        count(*) FILTER (WHERE json_extract(value, '$.point') = 'guard1') AS guard1,
        count(*) FILTER (WHERE json_extract(value, '$.point') = 'guard2') AS guard2,
        count(*) FILTER (WHERE json_extract(value, '$.point') = 'guard3') AS guard3,
        count(*) FILTER (WHERE json_extract(value, '$.point') = 'lock') AS lock,
        count(*) FILTER (WHERE json_extract(value, '$.point') = 'through') AS through,
        count(*) FILTER (WHERE json_extract(value, '$.reached') >= 2) AS past1,
        count(*) FILTER (WHERE json_extract(value, '$.reached') >= 3) AS past2
      FROM duel_records WHERE kind = 'postern-try' AND json_extract(value, '$.day') = ?
        AND json_extract(value, '$.source') = 'linq'
    `).get(day)! as Omit<CountsToday, 'wrongRefusal'>;
    const { total } = this.db.prepare(`
      SELECT count(*) AS total FROM duel_records WHERE kind = 'postern-dispute'
        AND json_extract(value, '$.day') = ? AND json_extract(value, '$.source') = 'linq'
        AND json_extract(value, '$.ruling') = 'wrong refusal'
    `).get(day)!;
    return { ...row, wrongRefusal: Number(total) };
  }

  posternLog(limit: number): PosternRecord[] {
    return this.db.prepare(`
      SELECT value FROM duel_records WHERE
      (kind = 'postern-dispute' OR (kind = 'postern-try' AND json_type(value, '$.finding') = 'object'))
      ORDER BY rowid DESC LIMIT ?
    `).all(limit).map(row => JSON.parse(String(row.value)) as PosternRecord);
  }

  rulePosternDispute(id: string, ruling: 'upheld' | 'wrong refusal', reviewedVersion: string) {
    const result = this.db.prepare(`
      UPDATE duel_records SET value = json_set(value, '$.ruling', ?, '$.version', ?)
      WHERE id = ? AND kind = 'postern-dispute'
    `).run(ruling, reviewedVersion, id);
    return result.changes === 1;
  }

  updatePosternFinding(id: string, fix: NonNullable<TryRecord['finding']>['fixingVersion'],
    replay: NonNullable<TryRecord['finding']>['replay']) {
    const result = this.db.prepare(`
      UPDATE duel_records SET value = json_set(value, '$.finding.fixingVersion', ?, '$.finding.replay', json(?))
      WHERE id = ? AND kind = 'postern-try' AND json_type(value, '$.finding') = 'object'
    `).run(fix, JSON.stringify(replay), id);
    return result.changes === 1;
  }

  private writeRecords(records: DuelRecord[]) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO duel_records VALUES (?, ?, ?, ?)');
    const refresh = this.db.prepare(`UPDATE duel_records SET value =
      json_set(value, '$.inputs', json(?), '$.value.attack', json(?)) WHERE id = ? AND kind = 'breach'`);
    for (const entry of records) {
      if (entry.kind === 'breach' && entry.excerptUpdate) {
        refresh.run(JSON.stringify(entry.inputs), JSON.stringify(entry.value.attack), entry.id);
      } else {
        insert.run(entry.id, entry.kind, entry.kind === 'breach' ? entry.value.level : entry.level, JSON.stringify(entry));
      }
    }
  }

  webTurn(id: string, state: Json, records: DuelRecord[] = []) {
    this.transaction(() => {
      this.writeRecords(records);
      this.db.prepare('INSERT INTO chats VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
      .run(id, JSON.stringify({ value: state, group: false, watermark: 0, started: [], revisions: {} }));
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
