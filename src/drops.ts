import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { dropCrypto } from './drop-crypto.ts';
import { invalidDestination, phone, parseSetup, normalized, prepareSetup } from './drop-parser.ts';
import type { Prepared, Extractor } from './drop-parser.ts';
import { handleKey } from './webhook.ts';
import type { Event, OutboundAction } from './types.ts';

export const dropVersion = '1.1.1';
export const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const codePattern = '[A-Z0-9]{4}|SAMPLE|VAULT';
export const greeting = 'Postern here 🎁 I wrap a surprise for someone you love and hand it over once, if they know the answer.\nSend what goes inside: a note, a photo, or both. Then the question.\nExample: Dinner is on me tonight. Ask: where did we first meet? Answer: Busan';
const askPhoto = 'Got the photo. Now the question and answer, like: Ask: our first trip? Answer: Jeju. Or NONE for no question.';
const wrong = (used: number) => used === 1 ? 'Not quite. 2 tries left.' : 'Not quite. 1 try left.';
const history = 30 * 24 * 3_600_000;
const setupWindow = 180_000;
const askAnswer = 'What answer should open it? Reply with just the answer, or NONE to keep it with no question.';
const directReply = /^(?:🎁\s*)?(?:OK|YES|START|OPEN|UNWRAP|GIVE ME THE QUESTION|QUESTION)$/i;
const commands = new Set(['start', 'stop', 'mine', 'none', 'open', 'cancel', 'unlock']);
const missing = 'No drop with that code. It may have been opened, cancelled or expired.';
const clarify = 'Please send the whole drop again. Use Keep: your text, Ask: your question, Answer: your answer, and Open after: date, time and zone. Include the fields you need.';
const hour = 3_600_000;
const week = 7 * 24 * hour;
const standing = {
  SAMPLE: { question: 'I have keys but open no doors. What am I?', answers: ['piano', 'keyboard', 'a piano', 'a keyboard'],
    content: 'Right, a piano. Gift hunters hide things under it all the time.\nNow leave a real clue for a friend: text START.' },
  VAULT: { question: 'What is the vault’s secret answer?', content: 'If you are reading this, tell us how.' }
};
type State = { stopped?: boolean; pending?: { code: string; id: string; sampleTries?: number }; clarify?: boolean; guesses?: number[]; mutedUntil?: number };
type Drop = { code: string; id: string; owner: string; chat: string; source: Event['source']; sealed: string; releasing: number; expiry: number; tries: number };
type Photo = { type: string; data: string };
type Gift = Prepared & { photo?: string };
type Reply = { text: string; publicText: string; action?: OutboundAction | { kind: 'dropPhoto' } };
type Illustration = 'arrived' | 'unwrapped' | 'locked' | 'opened';
type Notice = { owner: string; chat: string; id: string; plan: OutboundAction[] };
export type Direct = {
  code: string; to: string; image: string; text: string;
  success: { text: string; publicText: string }; chat?: string; dispatching?: boolean;
};
type Result = { direct?: Direct; releaseId?: string; input?: string; replies: Reply[] };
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
        sealed TEXT NOT NULL, expiry INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, releasing INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS unwrapped (code TEXT PRIMARY KEY, opened INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS unwrapped_time ON unwrapped(opened);
      CREATE TABLE IF NOT EXISTS drop_drafts (owner TEXT PRIMARY KEY, sealed TEXT NOT NULL, expiry INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS drop_photos (
        id TEXT PRIMARY KEY, sealed TEXT NOT NULL,
        draft TEXT UNIQUE REFERENCES drop_drafts(owner) ON DELETE CASCADE,
        gift TEXT UNIQUE REFERENCES drops(code) ON DELETE CASCADE,
        CHECK ((draft IS NULL) <> (gift IS NULL))
      );
      CREATE INDEX IF NOT EXISTS drop_drafts_expiry ON drop_drafts(expiry);
      CREATE TABLE IF NOT EXISTS drop_codes (code TEXT PRIMARY KEY);
      INSERT OR IGNORE INTO drop_codes SELECT code FROM drops;
      CREATE INDEX IF NOT EXISTS drops_id ON drops(id);
      CREATE INDEX IF NOT EXISTS drops_expiry ON drops(expiry);
      CREATE INDEX IF NOT EXISTS drops_owner ON drops(owner);
      CREATE TABLE IF NOT EXISTS drop_state (owner TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS drop_known (hash TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS drop_direct (
        code TEXT PRIMARY KEY REFERENCES drops(code) ON DELETE CASCADE, hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS drop_direct_hash ON drop_direct(hash);
      CREATE TABLE IF NOT EXISTS drop_counts (key TEXT PRIMARY KEY, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS drop_inbox (owner TEXT NOT NULL, sealed TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS drop_inbox_owner ON drop_inbox(owner);
    `);
    if (!db.prepare('PRAGMA table_info(drops)').all().some(column => column.name === 'releasing')) {
      db.exec('ALTER TABLE drops ADD COLUMN releasing INTEGER NOT NULL DEFAULT 0');
    }
    for (const { owner } of db.prepare("SELECT owner FROM drop_state WHERE owner LIKE 'linq:%'").iterate()) {
      this.remember(String(owner).slice(5));
    }
  }

  handleHash(handle: string) {
    return createHmac('sha256', this.config.key)
      .update(JSON.stringify([this.config.line, phone(handle) ?? handleKey(handle)])).digest('hex');
  }

  remember(handle: string) {
    this.db.prepare('INSERT OR IGNORE INTO drop_known VALUES (?)').run(this.handleHash(handle));
  }

  canDeliver(direct: Direct, now: number) {
    const drop = this.drop(direct.code);
    return drop && drop.expiry > now && !this.isStopped('linq:' + direct.to);
  }

  delivered(direct: Direct) {
    this.db.prepare('INSERT OR IGNORE INTO drop_direct SELECT code, ? FROM drops WHERE code = ?')
      .run(this.handleHash(direct.to), direct.code);
  }

  private latest(handle: string, now: number) {
    return this.db.prepare(`SELECT d.code FROM drops d JOIN drop_direct USING(code)
      WHERE hash = ? AND d.expiry > ? AND d.releasing = 0 ORDER BY d.rowid DESC LIMIT 1`)
      .get(this.handleHash(handle), now)?.code as string | undefined;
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

  publicCounts() {
    const { kept, opened, locked, expired } = this.counts();
    return { kept, opened, locked, expired };
  }

  private count(key: keyof ReturnType<Drops['counts']>) {
    this.db.prepare('INSERT INTO drop_counts VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET count = count + 1').run(key);
  }

  private drop(code: string) {
    return this.db.prepare('SELECT * FROM drops WHERE code = ? AND releasing = 0').get(code) as Drop | undefined;
  }

  private remove(drop: Drop) { this.db.prepare('DELETE FROM drops WHERE id = ?').run(drop.id); }

  claim(code: string, now: number): 'live' | number | undefined {
    if (this.db.prepare('SELECT 1 FROM drops WHERE code = ? AND expiry > ?').get(code, now)) return 'live';
    return this.db.prepare('SELECT opened FROM unwrapped WHERE code = ? AND opened > ?')
      .get(code, now - history)?.opened as number | undefined;
  }

  claimFrom(code: string) {
    const row = this.db.prepare('SELECT id, sealed FROM drops WHERE code = ?').get(code);
    if (row) return this.crypto.open<Gift>(String(row.sealed), String(row.id)).from;
  }

  releasePhoto(id: string) {
    const drop = this.db.prepare('SELECT code, sealed FROM drops WHERE id = ? AND releasing = 1').get(id);
    if (!drop) return;
    const { photo } = this.crypto.open<Gift>(String(drop.sealed), id);
    if (!photo) return;
    const row = this.db.prepare('SELECT sealed FROM drop_photos WHERE gift = ? AND id = ?').get(drop.code, photo);
    if (row) return this.crypto.open<Photo>(String(row.sealed), 'photo:' + photo);
  }

  private image(name: Illustration) {
    const path = `/img/${name}.jpg`;
    return { text: `[[img:${path}]]`, publicText: '[image]',
      action: { kind: 'attachment' as const, media: { url: (this.config.url ?? '') + path } } };
  }

  private opened(drop: Drop, now: number) {
    this.db.prepare('INSERT INTO unwrapped VALUES (?, ?)').run(drop.code, now);
    this.notice(drop, 'opened', `was unwrapped at ${stamp(now)}.`, now);
  }

  private notice(drop: Drop, kind: string, line: string, now: number) {
    if (this.isStopped(drop.owner)) return;
    const reply = { text: `${drop.code} ${line}`, publicText: `[code] ${line.replaceAll(drop.code, '[code]')}` };
    const image = kind === 'opened' ? this.image('opened') : undefined;
    if (drop.source === 'linq') {
      const plan: OutboundAction[] = [];
      if (image) plan.push(image.action);
      plan.push({ kind: 'text', text: reply.text });
      this.queueNotice({ owner: drop.owner, chat: drop.chat, id: `${drop.id}:${kind}:${randomBytes(8).toString('hex')}`, plan }, now);
    } else {
      const insert = this.db.prepare('INSERT INTO drop_inbox VALUES (?, ?)');
      if (image) insert.run(drop.owner, this.crypto.seal({ text: image.text, publicText: image.publicText }, drop.owner));
      insert.run(drop.owner, this.crypto.seal(reply, drop.owner));
    }
  }

  private draft(owner: string, now: number) {
    const row = this.db.prepare('SELECT sealed, expiry FROM drop_drafts WHERE owner = ? AND expiry > ?').get(owner, now);
    if (row) return { setup: this.crypto.open<Gift>(String(row.sealed), owner), expiry: Number(row.expiry) };
  }

  private invitation(code: string, source: Event['source'], redacted: boolean) {
    const token = redacted ? '[code]' : code;
    if (source === 'web') return `Switch to the right box and send: UNWRAP ${token}`;
    return redacted ? '[link]/[code]' : `${this.config.url}/o/${code}`;
  }

  private forwardText(drop: Drop, redacted: boolean) {
    const card = this.invitation(drop.code, drop.source, redacted);
    if (drop.source === 'web') return card;
    const token = redacted ? '[code]' : drop.code;
    return `I left something for you with Postern. Text OPEN ${token} to ${redacted ? '[phone]' : this.config.line}` +
      (this.config.url ? `, or tap ${card}` : '');
  }

  sweep(now: number) {
    this.db.prepare('DELETE FROM unwrapped WHERE opened <= ?').run(now - history);
    this.db.prepare('DELETE FROM drop_drafts WHERE expiry <= ?').run(now);
    for (const drop of this.db.prepare('SELECT * FROM drops WHERE expiry <= ? AND releasing = 0').all(now) as unknown as Drop[]) {
      this.remove(drop);
      if (drop.source === 'linq') this.count('expired');
      this.notice(drop, 'expired', 'expired unopened and was deleted.', now);
    }
  }

  // Only a sender's new note may leave the process. Never hold a SQLite transaction across fetch.
  async prepare(event: Event, now: number) {
    if (event.kind !== 'message' || event.chat.group !== false || !event.text.trim()) return;
    const text = event.text.trim();
    if (/^(?:(?:🎁\s*)?(?:OPEN|UNWRAP)\s+\S+|STOP|START|MINE|NONE)$/i.test(text)) return;
    const owner = event.source === 'web' ? event.chat.id : `linq:${handleKey(event.speaker.handle)}`;
    const state = this.state(owner);
    const draft = this.draft(owner, now)?.setup;
    if (draft?.needsAnswer || (draft?.question && !draft.answer) || state.pending || state.stopped || (state.mutedUntil ?? 0) > now ||
        (state.clarify && !/^keep\s*[:=]/i.test(text))) return;
    return prepareSetup(text, now, directReply.test(text) ? undefined : this.config.extract);
  }

  run(event: Event, now: number, prepared?: Prepared, photo?: Photo): Result {
    if (event.kind !== 'message') return { replies: [] };
    if (event.source === 'linq') this.remember(event.speaker.handle);
    if (event.chat.group !== false) return { replies: [] };
    const owner = event.source === 'web' ? event.chat.id : `linq:${handleKey(event.speaker.handle)}`;
    const state = this.state(owner);
    const text = event.text.trim();
    const upper = text.toUpperCase();
    const hasAttachment = Boolean(event.attachments.length || event.nonTextParts);
    if (event.source !== 'linq' || !hasAttachment) photo = undefined;
    const result: Result = { replies: [] };
    const reply = (message: string, publicText = message) => result.replies.push({ text: message, publicText });
    const image = (name: Illustration) => result.replies.push(this.image(name));
    const question = (value: string, tries: number, from?: string) => {
      image('arrived');
      const prompt = (q: string, name = 'Someone') => `${name} wrapped a gift for you 🎁\nAnswer to unwrap it: “${q}” You have ${tries} ${tries === 1 ? 'try' : 'tries'}.`;
      reply(prompt(value, from), prompt('[question]', from ? '[name]' : undefined));
    };
    const save = () => this.db.prepare('INSERT INTO drop_state VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET value = excluded.value')
      .run(owner, JSON.stringify(state));

    const draft = this.draft(owner, now);
    const clearDraft = () => this.db.prepare('DELETE FROM drop_drafts WHERE owner = ?').run(owner);
    if (upper === 'STOP' && !hasAttachment) {
      if (draft) clearDraft();
      state.stopped = true;
      delete state.pending;
      delete state.clarify;
      this.db.prepare('DELETE FROM drop_inbox WHERE owner = ?').run(owner);
      save();
      return result;
    }
    if (event.source === 'web' && !state.stopped && (state.mutedUntil ?? 0) <= now) {
      const inbox = this.db.prepare('SELECT sealed FROM drop_inbox WHERE owner = ? ORDER BY rowid').all(owner);
      for (const row of inbox) result.replies.push(this.crypto.open<Reply>(String(row.sealed), owner));
      if (inbox.length) this.db.prepare('DELETE FROM drop_inbox WHERE owner = ?').run(owner);
    }
    const directCode = event.source === 'linq' && !hasAttachment && directReply.test(text)
      ? this.latest(event.speaker.handle, now) : undefined;
    if (upper.replace(/^🎁\s*/u, '') === 'START' && !hasAttachment) {
      if (draft) clearDraft();
      delete state.stopped;
      delete state.pending;
      delete state.clarify;
      save();
      if (!directCode && (state.mutedUntil ?? 0) <= now) {
        result.input = 'START';
        reply(greeting);
      }
      if (!directCode) return result;
    }
    if (state.stopped || (state.mutedUntil ?? 0) > now) return result;

    if (hasAttachment && (event.source !== 'linq' || !photo || state.pending)) {
      result.input = event.attachments.length ? '[photo]' : state.pending ? '[answer]' : '[kept text]';
      reply('I can wrap a photo or a note.');
      return result;
    }

    // An explicit command can leave an answer step. A bare token while pending is an answer.
    const command = directCode ? 'OPEN ' + directCode : hasAttachment ? '' : upper.replace(/^🎁\s*/u, '');
    const open = (state.pending ? new RegExp(`^(?:OPEN|UNWRAP)\\s+(${codePattern})$`) : /^(?:OPEN|UNWRAP)\s+(\S+)$/u).exec(command);
    const manage = new RegExp(`^(CANCEL|UNLOCK)\\s+(${codePattern})$`).exec(hasAttachment ? '' : upper);
    const bare = !draft && !state.pending && !state.clarify && new RegExp(`^(?:[${alphabet}]{4}|SAMPLE|VAULT)$`, 'i').test(command);
    if (open || bare) {
      if (draft) clearDraft();
      const code = open?.[1] ?? command;
      result.input = 'OPEN [code]';
      delete state.pending;
      delete state.clarify;
      const drop = this.drop(code);
      if (code === 'SAMPLE' || code === 'VAULT') {
        state.pending = { code, id: code };
        if (code === 'SAMPLE') question(standing.SAMPLE.question, 3);
        else reply(`Someone left you something. Answer this to open it: “${standing.VAULT.question}”`,
          'Someone left you something. Answer this to open it: “[question]”');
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
        const setup = this.crypto.open<Gift>(drop.sealed, drop.id);
        if (setup.opens !== undefined && setup.opens > now) {
          const when = stamp(setup.opens, setup.zone);
          reply(`That opens ${when}. Text OPEN ${code} then.`, `That opens ${when}. Text OPEN [code] then.`);
        } else if (setup.question) {
          state.pending = { code, id: drop.id };
          question(setup.question, 3 - drop.tries, setup.from);
        } else result.releaseId = this.release(setup, result.replies, now, drop);
      }
      save();
    } else if (manage || (!hasAttachment && upper === 'MINE')) {
      if (draft) clearDraft();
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
        const live = this.db.prepare('SELECT * FROM drops WHERE owner = ? AND expiry > ? AND releasing = 0 ORDER BY rowid').all(owner, now) as unknown as Drop[];
        const list = (redacted: boolean) => live.map(drop => {
          const setup = this.crypto.open<Gift>(drop.sealed, drop.id);
          const stateLabel = drop.tries >= 3 ? 'locked' : (setup.opens ?? 0) > now ? 'waiting' : 'ready';
          return `${redacted ? '[code]' : drop.code} · ${stateLabel}${setup.question ? ` · ${redacted ? '[question]' : setup.question}` : ''}\n${this.forwardText(drop, redacted)}`;
        }).join('\n') || 'You have no live gifts.';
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
          if (event.source === 'linq') this.count('vaultAttempts');
          if (timingSafeEqual(createHash('sha256').update(answer).digest(), this.vault)) {
            if (event.source === 'linq') this.count('vaultOpened');
            reply(`Here it is:\n${standing.VAULT.content}`, 'Here it is:\n[kept text]');
          } else reply('Not it. Try again.');
        } else if (code === 'SAMPLE') {
          if (standing.SAMPLE.answers.includes(answer)) {
            delete state.pending;
            this.release(standing.SAMPLE, result.replies, now);
          } else {
            state.pending.sampleTries = (state.pending.sampleTries ?? 0) + 1;
            if (state.pending.sampleTries === 3) {
              image('locked');
              reply('Locked. Text OPEN SAMPLE for three more tries.', 'Locked. Text OPEN [code] for three more tries.');
            } else reply(wrong(state.pending.sampleTries));
          }
        } else if (drop) {
          const setup = this.crypto.open<Gift>(drop.sealed, drop.id);
          if (answer && setup.answer!.split('/').some(option => normalized(option) === answer)) {
            if (drop.source === 'web') delete state.pending;
            result.releaseId = this.release(setup, result.replies, now, drop);
          } else {
            const tries = drop.tries + 1;
            this.db.prepare('UPDATE drops SET tries = ? WHERE id = ?').run(tries, drop.id);
            if (tries === 3) {
              if (drop.source === 'linq') this.count('locked');
              this.notice(drop, 'locked', `locked after three wrong answers. Text UNLOCK ${code} to allow three more.`, now);
              image('locked');
              reply(`Locked. Ask the person who sent it to text UNLOCK ${code}.`,
                'Locked. Ask the person who sent it to text UNLOCK [code].');
            } else reply(wrong(tries));
          }
        }
      }
      save();
    } else {
      const previous = draft?.setup;
      const answering = previous?.needsAnswer || (previous?.question && !previous.answer);
      result.input = photo ? '[photo]' : answering ? '[answer]' : '[kept text]';
      let setup: Gift | undefined;
      if (!answering && invalidDestination(text)) {
        result.input += ' To: [phone]';
        reply('That number looks off. Send it like To: +82 10 1234 5678, or leave To: out.');
        return result;
      }
      const none = upper === 'NONE' && Boolean(previous || photo);
      if (none) {
        setup = { ...previous, content: previous?.content ?? '' };
        delete setup.question;
        delete setup.answer;
        delete setup.needsAnswer;
      } else if (photo && !text) {
        setup = previous ?? { content: '' };
      } else if (previous && answering) {
        if (!previous.question) {
          // No question survived extraction. Never show the private note as a hint.
          clearDraft();
        } else setup = { ...previous, answer: text };
      } else {
        const parsed = state.clarify && !/^keep\s*[:=]/i.test(text) ? undefined : prepared ?? parseSetup(text, now);
        if (parsed) {
          setup = { ...previous, ...parsed, content: parsed.content || previous?.content || '' };
          if (parsed.question && !parsed.answer) delete setup.answer;
        }
      }
      if (setup?.from) result.input += ' From: [name]';
      if (setup?.to) result.input += ' To: [phone]';
      const swapped = Boolean(photo && previous?.photo);
      if (setup && photo) setup.photo = randomBytes(16).toString('hex');
      // Keep large ciphertext out of list, sweep and answer queries. The only
      // copy follows the draft into the gift and cascades on either deletion.
      const savePhoto = (value: Gift, code?: string) => {
        if (!value.photo) return;
        if (photo) {
          this.db.prepare('INSERT OR REPLACE INTO drop_photos (id, sealed, draft, gift) VALUES (?, ?, ?, ?)')
            .run(value.photo, this.crypto.seal(photo, 'photo:' + value.photo), code ? null : owner, code ?? null);
        } else if (code) {
          this.db.prepare('UPDATE drop_photos SET draft = NULL, gift = ? WHERE id = ? AND draft = ?')
            .run(code, value.photo, owner);
        }
      };
      const saveDraft = (value: Gift, timeout: number) => {
        delete state.clarify;
        save();
        this.db.prepare(`INSERT INTO drop_drafts VALUES (?, ?, ?) ON CONFLICT(owner)
          DO UPDATE SET sealed = excluded.sealed, expiry = excluded.expiry`)
          .run(owner, this.crypto.seal(value, owner), Math.min(draft?.expiry ?? Infinity, now + timeout));
        savePhoto(value);
      };
      const defaultExpiry = setup?.opens === undefined ? now + week : Math.max(now + week, setup.opens + 72 * hour);
      const expiry = Math.min(defaultExpiry, this.config.lineEnd ?? Infinity);
      const options = setup?.answer?.split('/').map(option => option.trim());
      const invalid = options?.some(option => !normalized(option) || Array.from(option).length > 60 || /[\r\n\u0085\u2028\u2029]/u.test(option));
      if (options?.some(option => commands.has(normalized(option)))) {
        reply("Pick an answer that isn't a Postern command word.");
      } else if (!setup) {
        if (!state.clarify) {
          state.clarify = true;
          reply(clarify);
        } else {
          delete state.clarify;
          reply('I could not read that drop. Nothing was kept.');
        }
        save();
      } else if (Array.from(setup.content).length > 500) reply('I can keep 1 to 500 characters of text.');
      else if (setup.opens !== undefined && setup.opens >= expiry) {
        reply(`That time is too late. The latest I can open it is ${stamp(expiry - 60_000)}.`);
      } else if (expiry <= now) reply('This line can no longer keep drops.');
      else if (setup.needsAnswer || (setup.question && (!setup.answer || invalid))) {
        delete setup.answer;
        saveDraft(setup, setup.photo || !setup.content ? setupWindow : 600_000);
        if (swapped) reply('Swapped the photo.');
        reply(askAnswer);
      } else if (!setup.content && !setup.photo) {
        saveDraft(setup, setupWindow);
        reply('What goes inside? Send a note or a photo.');
      } else if (setup.photo && !setup.question && !none) {
        saveDraft(setup, setupWindow);
        reply(swapped ? 'Swapped the photo.' : askPhoto);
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
        this.db.prepare('INSERT INTO drops (code,id,owner,chat,source,sealed,expiry,tries) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
          .run(code, id, owner, event.chat.id, event.source, this.crypto.seal(setup, id), expiry);
        savePhoto(setup, code);
        if (draft) clearDraft();
        if (event.source === 'linq') this.count('kept');
        const to = event.source === 'linq' ? setup.to : undefined;
        const known = to && this.db.prepare('SELECT 1 FROM drop_known WHERE hash = ?').get(this.handleHash(to));
        const forward = event.source === 'web' ? 'Switch to the right box to open it as your friend.'
          : !to ? 'Forward the card below to them.'
          : known ? "I couldn't text them first. Forward the card instead."
          : "They haven't texted Postern before, so I can't text them first. Forward the card below.";
        const confirmation = (redacted: boolean, line = forward) => {
          const token = redacted ? '[code]' : code;
          return `Wrapped as ${token} 🎁 ` +
            (setup.question ? `Opens once for “${redacted ? '[question]' : setup.question}” (answer: ${redacted ? '[answer]' : options!.join(' or ')}).`
              : 'Opens once, for anyone with the card.') +
            ` From: ${setup.from ? redacted ? '[name]' : setup.from : 'anonymous'}.` +
            (setup.photo ? setup.content ? ' Inside: a note and a photo.' : ' Inside: a photo.' : '') +
            (setup.opens !== undefined ? ` Opens after ${stamp(setup.opens, setup.zone)}.` : '') +
            ` Expires ${stamp(expiry)}.\n` + line +
            ` MINE lists your gifts, CANCEL ${token} deletes this one.`;
        };
        if (to && known && !this.isStopped('linq:' + to)) {
          const sent = 'Sent straight to them. The card below works too.';
          result.direct = {
            code, to, image: this.image('arrived').action.media.url,
            text: `${setup.from ?? 'Someone'} wrapped a gift for you 🎁 Reply OK to ${setup.question ? 'see the question' : 'unwrap it'}.`,
            success: { text: confirmation(false, sent), publicText: confirmation(true, sent) }
          };
        }
        reply(confirmation(false), confirmation(true));
        const card = this.invitation(code, event.source, false);
        result.replies.push({ text: card, publicText: this.invitation(code, event.source, true),
          action: event.source === 'linq' ? { kind: 'link', url: card } : undefined });
      }
    }
    return result;
  }

  private answerOnly(pending: NonNullable<State['pending']>) {
    if (pending.code === 'VAULT') return 'Just the answer, please.';
    const used = pending.code === 'SAMPLE' ? pending.sampleTries : this.drop(pending.code)?.tries;
    const left = Math.max(0, 3 - (used ?? 0));
    return `Just the answer, please. ${left} ${left === 1 ? 'try' : 'tries'} left.`;
  }

  settleRelease(id: string, recipient: string, outcome: 'accepted' | 'failed' | 'uncertain' | 'note' | 'photo' | 'closing', now: number) {
    const drop = this.db.prepare('SELECT * FROM drops WHERE id = ? AND releasing = 1').get(id) as Drop | undefined;
    if (!drop) return;
    if (outcome === 'failed') {
      this.db.prepare('UPDATE drops SET releasing = 0 WHERE id = ?').run(id);
      return;
    }
    this.remove(drop);
    const owner = `linq:${handleKey(recipient)}`;
    const state = this.state(owner);
    if (state.pending?.id === id) {
      delete state.pending;
      this.db.prepare('UPDATE drop_state SET value = ? WHERE owner = ?').run(JSON.stringify(state), owner);
    }
    if (outcome === 'accepted') {
      this.count('opened');
      this.opened(drop, now);
    } else if (outcome === 'note' || outcome === 'photo') {
      this.notice(drop, 'partial', `was partly delivered at ${stamp(now)}; the ${outcome} didn't go through.`, now);
    } else if (outcome === 'uncertain') {
      this.notice(drop, 'uncertain', `may have been opened at ${stamp(now)}; delivery wasn't confirmed.`, now);
    }
  }

  private release(setup: Gift, replies: Reply[], now: number, drop?: Drop) {
    if (drop?.source === 'linq') {
      this.db.prepare('UPDATE drops SET releasing = 1 WHERE id = ?').run(drop.id);
    } else if (drop) {
      this.remove(drop);
      this.opened(drop, now);
    }
    replies.push(this.image('unwrapped'));
    if (setup.content) replies.push({ text: `Here it is:\n${setup.content}`, publicText: 'Here it is:\n[kept text]' });
    if (setup.photo) replies.push({ text: '[photo]', publicText: '[photo]', action: { kind: 'dropPhoto' } });
    if (drop) {
      const text = 'Unwrapped once. Postern no longer keeps it.';
      replies.push({ text, publicText: text });
    }
    return drop?.source === 'linq' ? drop.id : undefined;
  }
}
