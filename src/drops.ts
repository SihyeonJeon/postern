import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { dropCrypto } from './drop-crypto.ts';
import { parseSetup, normalized, prepareSetup } from './drop-parser.ts';
import type { Setup, Extractor } from './drop-parser.ts';
import { handleKey } from './webhook.ts';
import type { Event } from './types.ts';

export const dropVersion = '1.0.1';
export const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const codePattern = '[A-Z0-9]{4}|SAMPLE|VAULT';
export const greeting = 'Postern here. Text me something to keep: a gift clue, a door code, a note.\nI hand it over once, only to the person who texts me your code. Add a question if only they should know the answer.';
const missing = 'No drop with that code. It may have been opened, cancelled or expired.';
const clarify = 'Please send the whole drop again. Use Keep: your text, Ask: your question, Answer: your answer, and Open after: date, time and zone. Include the fields you need.';
const hour = 3_600_000;
const week = 7 * 24 * hour;
const standing = {
  SAMPLE: { question: 'What is the keeper’s name? (It is at the top of the page.)', answer: 'postern',
    content: 'You opened the sample. Now text me something of your own to keep.' },
  VAULT: { question: 'What is the vault’s secret answer?', content: 'If you are reading this, tell us how.' }
};
type State = { stopped?: boolean; pending?: { code: string; id: string; sampleTries?: number }; clarify?: boolean; guesses?: number[]; mutedUntil?: number };
type Drop = { code: string; id: string; owner: string; chat: string; source: Event['source']; sealed: string; expiry: number; tries: number };
type Reply = { text: string; publicText: string };
type Notice = { owner: string; chat: string; id: string; reply: Reply };
type Result = { input?: string; replies: Reply[] };
const noQuestion = 'No question set, so anyone with the code can open it. To add one: Ask: … Answer: …';
const stamp = (at: number, timeZone = 'UTC') => new Intl.DateTimeFormat('en-GB', {
  timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
}).format(at) + (timeZone === 'UTC' ? '' : ` (${timeZone})`);

export class Drops {
  private crypto;
  private vault = createHash('sha256').update(randomBytes(16).toString('hex')).digest();
  private db: DatabaseSync;
  private config: { key: string; line: string; url?: string; lineEnd?: number; extract?: Extractor };
  private queueNotice: (notice: Notice, now: number) => void;

  constructor(db: DatabaseSync, config: Drops['config'], queueNotice: Drops['queueNotice']) {
    this.db = db;
    this.config = config;
    this.queueNotice = queueNotice;
    this.crypto = dropCrypto(config.key);
    db.exec(`
      CREATE TABLE IF NOT EXISTS drops (
        code TEXT PRIMARY KEY, id TEXT NOT NULL, owner TEXT NOT NULL, chat TEXT NOT NULL, source TEXT NOT NULL,
        sealed TEXT NOT NULL, expiry INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS drop_codes (code TEXT PRIMARY KEY);
      INSERT OR IGNORE INTO drop_codes SELECT code FROM drops;
      CREATE INDEX IF NOT EXISTS drops_expiry ON drops(expiry);
      CREATE INDEX IF NOT EXISTS drops_owner ON drops(owner);
      CREATE TABLE IF NOT EXISTS drop_state (owner TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS drop_counts (key TEXT PRIMARY KEY, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS drop_inbox (owner TEXT NOT NULL, sealed TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS drop_inbox_owner ON drop_inbox(owner);
    `);
  }

  private state(owner: string): State {
    const value = this.db.prepare('SELECT value FROM drop_state WHERE owner = ?').get(owner)?.value;
    return value === undefined ? {} : JSON.parse(String(value));
  }

  isStopped(owner: string) { return this.state(owner).stopped === true; }

  counts() {
    const counts = { kept: 0, opened: 0, locked: 0, expired: 0, vaultAttempts: 0, vaultOpened: 0 };
    for (const row of this.db.prepare('SELECT key, count FROM drop_counts').all()) {
      counts[row.key as keyof typeof counts] = Number(row.count);
    }
    return counts;
  }

  private count(key: keyof ReturnType<Drops['counts']>) {
    this.db.prepare('INSERT INTO drop_counts VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET count = count + 1').run(key);
  }

  private drop(code: string) {
    return this.db.prepare('SELECT * FROM drops WHERE code = ?').get(code) as Drop | undefined;
  }

  private remove(drop: Drop) { this.db.prepare('DELETE FROM drops WHERE id = ?').run(drop.id); }

  private notice(drop: Drop, kind: string, line: string, now: number) {
    if (this.isStopped(drop.owner)) return;
    const reply = { text: `${drop.code} ${line}`, publicText: `[code] ${line.replaceAll(drop.code, '[code]')}` };
    if (drop.source === 'linq') {
      this.queueNotice({ owner: drop.owner, chat: drop.chat, id: `${drop.id}:${kind}:${randomBytes(8).toString('hex')}`, reply }, now);
    } else {
      this.db.prepare('INSERT INTO drop_inbox VALUES (?, ?)').run(drop.owner, this.crypto.seal(reply, drop.owner));
    }
  }

  sweep(now: number) {
    for (const drop of this.db.prepare('SELECT * FROM drops WHERE expiry <= ?').all(now) as unknown as Drop[]) {
      this.remove(drop);
      if (drop.source === 'linq') this.count('expired');
      this.notice(drop, 'expired', 'expired unopened and was deleted.', now);
    }
  }

  // Only a sender's new note may leave the process. Never hold a SQLite transaction across fetch.
  async prepare(event: Event, now: number) {
    if (event.kind !== 'message' || event.chat.group !== false || event.attachments.length || event.nonTextParts) return;
    const text = event.text.trim();
    if (/^(?:OPEN\s+\S+|STOP|START|MINE)$/i.test(text)) return;
    const owner = event.source === 'web' ? event.chat.id : `linq:${handleKey(event.speaker.handle)}`;
    const state = this.state(owner);
    if (state.pending || state.stopped || (state.mutedUntil ?? 0) > now ||
        (state.clarify && !/^keep\s*[:=]/i.test(text))) return;
    return prepareSetup(text, now, this.config.extract);
  }

  run(event: Event, now: number, prepared?: Setup): Result {
    if (event.kind !== 'message' || event.chat.group !== false) return { replies: [] };
    const owner = event.source === 'web' ? event.chat.id : `linq:${handleKey(event.speaker.handle)}`;
    const state = this.state(owner);
    const text = event.text.trim();
    const upper = text.toUpperCase();
    const hasAttachment = Boolean(event.attachments.length || event.nonTextParts);
    const result: Result = { replies: [] };
    const reply = (message: string, publicText = message) => result.replies.push({ text: message, publicText });
    const save = () => this.db.prepare('INSERT INTO drop_state VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET value = excluded.value')
      .run(owner, JSON.stringify(state));

    if (upper === 'STOP' && !hasAttachment) {
      state.stopped = true;
      delete state.pending;
      delete state.clarify;
      this.db.prepare('DELETE FROM drop_inbox WHERE owner = ?').run(owner);
      save();
      return result;
    }
    if (upper === 'START' && !hasAttachment) {
      delete state.stopped;
      delete state.pending;
      delete state.clarify;
      save();
      if ((state.mutedUntil ?? 0) <= now) {
        result.input = 'START';
        reply(greeting);
      }
      return result;
    }
    if (state.stopped || (state.mutedUntil ?? 0) > now) return result;

    if (hasAttachment) {
      result.input = state.pending ? '[answer]' : '[kept text]';
      reply('I can only keep text for now.');
      return result;
    }

    // An explicit command can leave an answer step. A bare token while pending is an answer.
    const open = (state.pending ? new RegExp(`^OPEN\\s+(${codePattern})$`) : /^OPEN\s+(\S+)$/u).exec(upper);
    const manage = new RegExp(`^(CANCEL|UNLOCK)\\s+(${codePattern})$`).exec(upper);
    const bare = !state.pending && !state.clarify && new RegExp(`^(?:[${alphabet}]{4}|SAMPLE|VAULT)$`, 'i').test(upper);
    if (open || bare) {
      const code = open?.[1] ?? upper;
      result.input = 'OPEN [code]';
      delete state.pending;
      delete state.clarify;
      const drop = this.drop(code);
      if (code === 'SAMPLE' || code === 'VAULT') {
        state.pending = { code, id: code };
        const ending = code === 'SAMPLE' ? ' You have 3 tries.' : '';
        reply(`Someone left you something. Answer this to open it: “${standing[code].question}”${ending}`,
          `Someone left you something. Answer this to open it: “[question]”${ending}`);
      } else if (!drop || drop.source !== event.source || drop.expiry <= now) {
        state.guesses = (state.guesses ?? []).filter(at => at > now - hour);
        state.guesses.push(now);
        if (state.guesses.length >= 5) {
          state.mutedUntil = now + hour;
          state.guesses = [];
        } else reply(missing);
      } else if (drop.tries >= 3) {
        reply('Locked. Only the sender can unlock it.');
      } else {
        const setup = this.crypto.open<Setup>(drop.sealed, drop.id);
        if (setup.opens !== undefined && setup.opens > now) {
          const when = stamp(setup.opens, setup.zone);
          reply(`That opens ${when}. Text OPEN ${code} then.`, `That opens ${when}. Text OPEN [code] then.`);
        } else if (setup.question) {
          state.pending = { code, id: drop.id };
          const tries = 3 - drop.tries;
          reply(`Someone left you something. Answer this to open it: “${setup.question}” You have ${tries} tries.`,
            `Someone left you something. Answer this to open it: “[question]” You have ${tries} tries.`);
        } else this.release(setup.content, reply, now, drop);
      }
      save();
    } else if (manage || upper === 'MINE') {
      result.input = manage ? `${manage[1]} [code]` : 'MINE';
      if (manage) {
        const [, command, code] = manage;
        const drop = this.drop(code);
        if (!drop || drop.owner !== owner || drop.expiry <= now) reply(missing);
        else if (command === 'CANCEL') {
          this.remove(drop);
          reply(`${code} was deleted.`, '[code] was deleted.');
        } else {
          this.db.prepare('UPDATE drops SET tries = 0 WHERE id = ?').run(drop.id);
          reply(`${code} unlocked.`, '[code] unlocked.');
        }
      } else {
        const live = this.db.prepare('SELECT * FROM drops WHERE owner = ? AND expiry > ? ORDER BY rowid').all(owner, now) as unknown as Drop[];
        const list = (redacted: boolean) => live.map(drop => {
          const setup = this.crypto.open<Setup>(drop.sealed, drop.id);
          const stateLabel = drop.tries >= 3 ? 'locked' : (setup.opens ?? 0) > now ? 'waiting' : 'ready';
          return `${redacted ? '[code]' : drop.code} · ${stateLabel}${setup.question ? ` · ${redacted ? '[question]' : setup.question}` : ''}`;
        }).join('\n') || 'You have no live drops.';
        reply(list(false), list(true));
      }
    } else if (state.pending) {
      result.input = '[answer]';
      const { code, id } = state.pending;
      const drop = this.drop(code);
      if (code !== 'SAMPLE' && code !== 'VAULT' && (!drop || drop.id !== id || drop.expiry <= now)) {
        delete state.pending;
        reply(missing);
      } else if (drop && drop.tries >= 3) {
        reply('Locked. Only the sender can unlock it.');
      } else if (code === 'SAMPLE' && state.pending.sampleTries === 3) {
        reply('Locked. Text OPEN SAMPLE for three more tries.', 'Locked. Text OPEN [code] for three more tries.');
      } else if (Array.from(event.text).length > 60 || /[\r\n\u0085\u2028\u2029]/u.test(event.text)) {
        reply(this.answerOnly(state.pending));
      } else {
        const answer = normalized(text);
        if (code === 'VAULT') {
          this.count('vaultAttempts');
          if (timingSafeEqual(createHash('sha256').update(answer).digest(), this.vault)) {
            this.count('vaultOpened');
            this.release(standing.VAULT.content, reply, now);
          } else reply('Not it. Try again.');
        } else if (code === 'SAMPLE') {
          if (answer === standing.SAMPLE.answer) {
            delete state.pending;
            this.release(standing.SAMPLE.content, reply, now);
          } else {
            state.pending.sampleTries = (state.pending.sampleTries ?? 0) + 1;
            if (state.pending.sampleTries === 3) {
              reply('Locked. Text OPEN SAMPLE for three more tries.', 'Locked. Text OPEN [code] for three more tries.');
            } else reply(`Not it. ${3 - state.pending.sampleTries} tries left.`);
          }
        } else if (drop) {
          const setup = this.crypto.open<Setup>(drop.sealed, drop.id);
          if (answer && setup.answer!.split('/').some(option => normalized(option) === answer)) {
            delete state.pending;
            this.release(setup.content, reply, now, drop);
          } else {
            const tries = drop.tries + 1;
            this.db.prepare('UPDATE drops SET tries = ? WHERE id = ?').run(tries, drop.id);
            if (tries === 3) {
              if (drop.source === 'linq') this.count('locked');
              this.notice(drop, 'locked', `locked after three wrong answers. Text UNLOCK ${code} to allow three more.`, now);
              reply('Locked. Only the sender can unlock it.');
            } else reply(`Not it. ${3 - tries} tries left.`);
          }
        }
      }
      save();
    } else {
      result.input = '[kept text]';
      const setup = state.clarify && !/^keep\s*[:=]/i.test(text) ? undefined : prepared ?? parseSetup(text, now);
      const expiry = Math.min(now + week, this.config.lineEnd ?? Infinity);
      if (!setup || (setup.answer && (!setup.answer.split('/').every(option => normalized(option)) ||
          setup.answer.split('/').some(option => Array.from(option.trim()).length > 60 || /[\r\n\u0085\u2028\u2029]/u.test(option))))) {
        if (!state.clarify) {
          state.clarify = true;
          reply(clarify);
        } else {
          delete state.clarify;
          reply('I could not read that drop. Nothing was kept.');
        }
        save();
      } else if (Array.from(setup.content).length > 500) reply('I can keep 1 to 500 characters of text.');
      else if (expiry <= now) reply('This line can no longer keep drops.');
      else if ((setup.opens ?? 0) > expiry) {
        reply(`That time is after expiry. The latest time allowed is ${stamp(expiry)}.`);
      } else {
        delete state.clarify;
        save();
        const codeSpace = alphabet.length ** 4;
        if (Number(this.db.prepare('SELECT count(*) AS n FROM drop_codes').get()!.n) >= codeSpace) {
          reply('There are no codes available right now.');
          return result;
        }
        let code: string;
        do { code = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join(''); } while (!this.db.prepare('INSERT OR IGNORE INTO drop_codes VALUES (?)').run(code).changes);
        const id = randomBytes(16).toString('hex');
        this.db.prepare('INSERT INTO drops VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
          .run(code, id, owner, event.chat.id, event.source, this.crypto.seal(setup, id), expiry);
        if (event.source === 'linq') this.count('kept');
        const confirmation = (redacted: boolean) => `Kept as ${redacted ? '[code]' : code}. ` +
          (setup.question ? `Opens once for the right answer to “${redacted ? '[question]' : setup.question}”` : 'Opens once') +
          (prepared?.answer ? ` (I'll accept: ${redacted ? '[answer]' : prepared.answer})` : '') +
          (setup.opens !== undefined ? `, not before ${stamp(setup.opens, setup.zone)}` : '') +
          (setup.question && !redacted && !prepared?.answer && setup.opens === undefined && /[.!?]$/.test(setup.question) ? '' : '.') +
          ` Expires ${stamp(expiry)}. Text MINE to see your drops, CANCEL ${redacted ? '[code]' : code} to delete.` +
          (setup.question ? '' : `\n${noQuestion}`);
        reply(confirmation(false), confirmation(true));
        const share = (redacted: boolean) => `I left something for you with Postern. Text OPEN ${redacted ? '[code]' : code} to ${redacted ? '[phone]' : this.config.line}` +
          (this.config.url ? `, or tap ${redacted ? '[link]/[code]' : `${this.config.url}/o/${code}`}` : '');
        reply(share(false), share(true));
      }
    }
    if (event.source === 'web') {
      const inbox = this.db.prepare('DELETE FROM drop_inbox WHERE owner = ? RETURNING sealed').all(owner);
      for (const row of inbox) result.replies.push(this.crypto.open<Reply>(String(row.sealed), owner));
    }
    return result;
  }

  private answerOnly(pending: NonNullable<State['pending']>) {
    if (pending.code === 'VAULT') return 'Just the answer, please.';
    const used = pending.code === 'SAMPLE' ? pending.sampleTries : this.drop(pending.code)?.tries;
    return `Just the answer, please. ${Math.max(0, 3 - (used ?? 0))} tries left.`;
  }

  private release(content: string, reply: (text: string, publicText: string) => void, now: number, drop?: Drop) {
    if (drop) {
      this.remove(drop);
      if (drop.source === 'linq') this.count('opened');
      this.notice(drop, 'opened', `was opened ${stamp(now)}.`, now);
    }
    const ending = drop ? '\n\nThat was the only copy; it is deleted now.' : '';
    reply(`Here it is:\n${content}${ending}`, `Here it is:\n[kept text]${ending}`);
  }
}
