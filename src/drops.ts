import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { dropCrypto } from './drop-crypto.ts';
import { invalidDestination, phone, parseSetup, normalized, prepareSetup } from './drop-parser.ts';
import type { Prepared, Extractor } from './drop-parser.ts';
import { agentInput, applyProposal, askAgent, commands } from './drop-agent.ts';
import type { Draft, Proposal, SenderAgent } from './drop-agent.ts';
import { handleKey } from './webhook.ts';
import type { Event, OutboundAction } from './types.ts';
import { readFileSync } from 'node:fs';

import { catalog, chooseLanguage, clearLanguages, en, format, languageWord, stamp, triesLeft } from './drop-copy.ts';
import type { Catalog } from './drop-copy.ts';

export const appVersion: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
// Cache key for page assets and gift images: every release fetches them fresh.
export const dropVersion = appVersion;
export const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const codePattern = '[A-Z0-9]{4}|SAMPLE|VAULT';
export const greeting = en.greeting;
const history = 30 * 24 * 3_600_000;
const setupWindow = 30 * 60_000;
const bareCode = new RegExp(`^(?:[${alphabet}]{4}|SAMPLE|VAULT)$`, 'i');
const manageCode = new RegExp(`^(CANCEL|UNLOCK)\\s+(${codePattern})$`);
const openCode = /^(?:OPEN|UNWRAP|열기)\s+(\S+)$/u;
const directReply = /^(?:🎁\s*)?(?:OK|YES|START|OPEN|UNWRAP|GIVE ME THE QUESTION|QUESTION|네|응|질문|시작)$/i;
const hour = 3_600_000;
const week = 7 * 24 * hour;
const sampleAnswers = ['piano', 'keyboard', 'a piano', 'a keyboard', '피아노', '키보드'];
// Gifts built into Postern: anyone can open them, any number of times, and they never expire.
const builtIn = {
  SAMPLE: { question: 'sample-question', note: 'sample-note', answers: sampleAnswers },
  XMAS: { question: 'xmas-question', note: 'xmas-note', hint: 'xmas-hint', from: 'Postern', photo: 'xmas',
    answers: ['pink', 'pinkmas', 'hot pink', 'pastel pink', '핑크', '핑크색', '분홍', '분홍색', '핑크마스'] }
} as const;
const isBuiltIn = (code: string): code is keyof typeof builtIn => Object.hasOwn(builtIn, code);
type State = { stopped?: boolean; pending?: { code: string; id: string; sampleTries?: number }; clarify?: boolean; guesses?: number[]; mutedUntil?: number; missed?: number; wraps?: number; got?: boolean; back?: boolean; offTopic?: number; idle?: number; quietUntil?: number; told?: boolean; last?: { code: string; at: number }; language?: 'en' | 'ko' };
type Drop = { code: string; id: string; owner: string; chat: string; source: Event['source']; sealed: string; releasing: number; expiry: number; tries: number };
type Photo = { type: string; data: string };
type Gift = Draft;
type Reply = { text: string; publicText: string; action?: OutboundAction | { kind: 'dropPhoto'; fail?: string }; split?: OutboundAction[] };
type Illustration = 'arrived' | 'unwrapped' | 'locked' | 'opened' | 'xmas';
type Notice = { owner: string; chat: string; id: string; plan: OutboundAction[] };
export type Direct = {
  code: string; to: string; image: string; text: string;
  success: { text: string; publicText: string }; chat?: string; dispatching?: boolean;
};
type Result = { direct?: Direct; releaseId?: string; input?: string; replies: Reply[] };
function ownerCopy(drop: Drop) {
  return drop.source === 'linq' ? catalog(drop.owner.slice('linq:'.length)) : en;
}

export class Drops {
  private crypto;
  private vault = createHash('sha256').update(randomBytes(16).toString('hex')).digest();
  private db: DatabaseSync;
  private config: { key: string; line: string; url?: string; lineEnd?: number; agent?: SenderAgent; extract?: Extractor; agentCaps?: { sender: number; all: number } };
  // Model calls today, per sender and in total. Past a cap the labeled parser answers instead.
  private agentCalls = { day: -1, all: 0, senders: new Map<string, number>() };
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
      CREATE TABLE IF NOT EXISTS drop_extras (
        id TEXT PRIMARY KEY, sealed TEXT NOT NULL,
        draft TEXT UNIQUE REFERENCES drop_drafts(owner) ON DELETE CASCADE,
        gift TEXT UNIQUE REFERENCES drops(code) ON DELETE CASCADE,
        CHECK ((draft IS NULL) <> (gift IS NULL))
      );
      CREATE INDEX IF NOT EXISTS drop_drafts_expiry ON drop_drafts(expiry);
      CREATE TABLE IF NOT EXISTS drop_codes (code TEXT PRIMARY KEY);
      INSERT OR IGNORE INTO drop_codes SELECT code FROM drops;
      INSERT OR IGNORE INTO drop_codes VALUES ('XMAS');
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
    clearLanguages();
    for (const { owner, value } of db.prepare("SELECT owner, value FROM drop_state WHERE owner LIKE 'linq:%'").iterate()) {
      this.remember(String(owner).slice(5));
      chooseLanguage(String(owner).slice(5), (JSON.parse(String(value)) as State).language);
    }
  }

  handleHash(handle: string) {
    return createHmac('sha256', this.config.key)
      .update(JSON.stringify([this.config.line, phone(handle) ?? handleKey(handle)])).digest('hex');
  }

  // True when the gift waiting for this sender lists the text as one of its answers.
  answers(pending: State['pending'], text: string) {
    const waiting = pending ? this.drop(pending.code) : undefined;
    return Boolean(waiting && waiting.id === pending!.id &&
      this.crypto.open<Gift>(waiting.sealed, waiting.id).answer?.split('/').some(option => normalized(option) === normalized(text)));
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

  // A phone number sent within 30 minutes of wrapping, with no draft open, names who gets that gift.
  private laterNumber(state: State, text: string, now: number) {
    if (!state.last || now - state.last.at > 30 * 60_000 || /[:：=]/.test(text) || Array.from(text).length > 60) return;
    const found = /\+?\d[\d ()-]{7,}\d/.exec(text);
    return found ? phone(found[0]) : undefined;
  }

  private afterMiss(state: State, text: string, now: number) {
    return state.missed !== undefined && now - state.missed <= 10 * 60_000 && Boolean(text) &&
      Array.from(text).length <= 60 && !/[:：\r\n]/.test(text) && !commands.has(normalized(text)) &&
      !openCode.test(text.toUpperCase()) && !manageCode.test(text.toUpperCase());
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
    const counts = { kept: 0, opened: 0, locked: 0, expired: 0, vaultAttempts: 0, vaultOpened: 0, returned: 0, wrappedBack: 0, promoOpened: 0 };
    for (const row of this.db.prepare('SELECT key, count FROM drop_counts').all()) {
      counts[row.key as keyof typeof counts] = Number(row.count);
    }
    return counts;
  }

  texters() {
    return Number(this.db.prepare("SELECT count(*) AS n FROM drop_state WHERE owner LIKE 'linq:%'").get()!.n);
  }

  publicCounts() {
    const { kept, opened, locked, expired, returned, wrappedBack } = this.counts();
    return { kept, opened, locked, expired, returned, wrappedBack };
  }

  private count(key: keyof ReturnType<Drops['counts']>) {
    this.db.prepare('INSERT INTO drop_counts VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET count = count + 1').run(key);
  }

  private drop(code: string) {
    return this.db.prepare('SELECT * FROM drops WHERE code = ? AND releasing = 0').get(code) as Drop | undefined;
  }

  private remove(drop: Drop) { this.db.prepare('DELETE FROM drops WHERE id = ?').run(drop.id); }

  claim(code: string, now: number): 'live' | number | undefined {
    if (code === 'XMAS') return 'live';
    if (this.db.prepare('SELECT 1 FROM drops WHERE code = ? AND expiry > ?').get(code, now)) return 'live';
    return this.db.prepare('SELECT opened FROM unwrapped WHERE code = ? AND opened > ?')
      .get(code, now - history)?.opened as number | undefined;
  }

  claimFrom(code: string) {
    if (code === 'XMAS') return builtIn.XMAS.from;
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

  // The photo a sender set aside for a recipient who uses up every try.
  failPhoto(code: string) {
    const drop = this.db.prepare('SELECT id, sealed FROM drops WHERE code = ?').get(code);
    if (!drop) return;
    const { failPhoto } = this.crypto.open<Gift>(String(drop.sealed), String(drop.id));
    if (!failPhoto) return;
    const row = this.db.prepare('SELECT sealed FROM drop_extras WHERE gift = ? AND id = ?').get(code, failPhoto);
    if (row) return this.crypto.open<Photo>(String(row.sealed), 'photo:' + failPhoto);
  }

  private image(name: Illustration) {
    const path = `/img/${name}.jpg`;
    return { text: `[[img:${path}]]`, publicText: '[image]',
      action: { kind: 'attachment' as const, media: { url: `${this.config.url ?? ''}${path}?v=${dropVersion}` } } };
  }

  private right(copy: Catalog, confetti: boolean): Reply {
    const reply: Reply = { text: copy['unwrapped-right'], publicText: copy['unwrapped-right'] };
    if (confetti) Object.defineProperty(reply, 'split', { enumerable: false, configurable: true,
      value: [{ kind: 'text', text: copy['unwrapped-right'], screen: 'confetti' }] });
    return reply;
  }

  private limit(drop: Drop) { return this.crypto.open<Gift>(drop.sealed, drop.id).maxTries ?? 3; }

  private opened(drop: Drop, now: number) {
    this.db.prepare('INSERT INTO unwrapped VALUES (?, ?)').run(drop.code, now);
    this.notice(drop, 'opened', now);
  }

  private notice(drop: Drop, kind: 'opened' | 'locked' | 'expired' | 'partial' | 'uncertain', now: number, item = '') {
    if (this.isStopped(drop.owner)) return;
    const copy = ownerCopy(drop);
    const setup = this.crypto.open<Gift>(drop.sealed, drop.id);
    const key = kind === 'opened' && setup.question ? 'notice-opened-try' : `notice-${kind}` as const;
    const text = format(copy[key], { CODE: drop.code, stamp: stamp(copy, now), item,
      n: kind === 'opened' ? drop.tries + 1 : setup.maxTries ?? 3,
      wrongs: (setup.maxTries ?? 3) === 1 ? '1 wrong answer' : `${setup.maxTries ?? 3} wrong answers` });
    const reply = { text, publicText: text.replaceAll(drop.code, '[code]') };
    // Mascot pictures go out only when a gift arrives.
    const image = undefined as ReturnType<Drops['image']> | undefined;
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

  hasDraft(owner: string, now: number) {
    return Boolean(this.db.prepare('SELECT 1 FROM drop_drafts WHERE owner = ? AND expiry > ?').get(owner, now));
  }

  private draft(owner: string, now: number) {
    const row = this.db.prepare('SELECT sealed, expiry FROM drop_drafts WHERE owner = ? AND expiry > ?').get(owner, now);
    if (row) return { setup: this.crypto.open<Gift>(String(row.sealed), owner), expiry: Number(row.expiry) };
  }

  private invitation(code: string, source: Event['source'], redacted: boolean) {
    const token = redacted ? '[code]' : code;
    if (source === 'web') return format(en['web-card'], { CODE: token });
    return redacted ? '[link]/[code]' : `${this.config.url}/o/${code}`;
  }

  private forwardText(drop: Drop, redacted: boolean) {
    const card = this.invitation(drop.code, drop.source, redacted);
    if (drop.source === 'web') return card;
    const token = redacted ? '[code]' : drop.code;
    const copy = ownerCopy(drop);
    return format(copy['mine-invite'], { CODE: token, phone: redacted ? '[phone]' : this.config.line }) +
      (this.config.url ? format(copy['mine-link'], { card }) : '');
  }

  sweep(now: number) {
    this.db.prepare('DELETE FROM unwrapped WHERE opened <= ?').run(now - history);
    this.db.prepare('DELETE FROM drop_drafts WHERE expiry <= ?').run(now);
    for (const drop of this.db.prepare('SELECT * FROM drops WHERE expiry <= ? AND releasing = 0').all(now) as unknown as Drop[]) {
      this.remove(drop);
      if (drop.source === 'linq') this.count('expired');
      this.notice(drop, 'expired', now);
    }
  }

  // Route before making any request. Recipient guesses must stay local.
  async prepare(event: Event, now: number) {
    if (event.kind !== 'message' || event.chat.group !== false) return;
    const text = event.text.trim();
    const owner = event.source === 'web' ? event.chat.id : `linq:${handleKey(event.speaker.handle)}`;
    const state = this.state(owner);
    if (state.pending || state.stopped || (state.mutedUntil ?? 0) > now) return;
    const draft = this.draft(owner, now)?.setup;
    const photo = Boolean(event.attachments.length || event.nonTextParts);
    const answering = draft?.needsAnswer || (draft?.question && !draft.answer);
    if (!photo) {
      const upper = text.toUpperCase();
      const command = upper.replace(/^🎁\s*/u, '');
      if ((!text && !draft) || upper === 'STOP' || (event.source === 'linq' && !draft && languageWord.test(text)) || upper === 'MINE' || command === 'START' || command === '시작' ||
          manageCode.test(upper) || openCode.test(command) || (!draft && !state.clarify && bareCode.test(command)) ||
          (answering && upper === 'NONE') || (!draft && event.source === 'linq' && this.laterNumber(state, text, now)) ||
          (event.source === 'linq' && directReply.test(text) && this.latest(event.speaker.handle, now))) return;
    }
    // The text right after a code Postern did not find is taken as an answer to that gift, not as a new gift.
    if (!photo && !draft && this.afterMiss(state, text, now)) return;
    if (this.config.agent) {
      const labeled = parseSetup(text, now);
      // "Wrap this note for Sam: “…”" keeps the quoted note only; an unquoted instruction goes to the agent.
      const quoted = labeled && /^[^"“”]{0,80}[:：]\s*["“]([^"“”]{1,500})["”][.!]?$/su.exec(labeled.content);
      if (labeled && quoted) labeled.content = quoted[1].trim();
      const instruction = labeled && !quoted && /^(?:please\s+|can you\s+|could you\s+)?(?:wrap|send|gift)\b/i.test(labeled.content) &&
        (state.quietUntil ?? 0) <= now;
      // An answer that runs on into another sentence ("Mangwon. If she misses, hint: …") goes to the agent.
      const runOn = Boolean(labeled?.answer && /[.!?。]\s+\S/u.test(labeled.answer));
      if (!instruction && !runOn && labeled?.question && labeled.answer && (labeled.content || draft?.content || draft?.photo || photo) &&
          Array.from(labeled.content).length <= 500 && Array.from(labeled.question).length <= 200 && (labeled.opens ?? -Infinity) < (this.config.lineEnd ?? Infinity) &&
          labeled.answer.split('/').every(a => normalized(a) && !commands.has(normalized(a)) &&
            Array.from(a.trim()).length <= 60 && !/[\r\n\u0085\u2028\u2029]/u.test(a))) return labeled;
      // While the day lock is on, no agent call is made for this sender. A complete labeled gift still wraps.
      if (!photo && ((state.quietUntil ?? 0) > now || Array.from(text).length > 1000)) return;
      const language = event.source === 'web'
        ? (/[\uac00-\ud7a3]/u.test([...draft?.messages ?? [], text].join(' ')) ? 'ko' : 'en')
        : catalog(handleKey(event.speaker.handle)) === en ? 'en' : 'ko';
      const caps = this.config.agentCaps ?? { sender: Infinity, all: Infinity };
      const day = Math.floor(now / 86_400_000);
      if (this.agentCalls.day !== day) this.agentCalls = { day, all: 0, senders: new Map() };
      const used = this.agentCalls.senders.get(owner) ?? 0;
      if (used < caps.sender && this.agentCalls.all < caps.all) {
        this.agentCalls.all++;
        this.agentCalls.senders.set(owner, used + 1);
        const response = await askAgent(this.config.agent, agentInput(draft, language, now, text, photo));
        if (response) return response;
      } else if (used === caps.sender || this.agentCalls.all === caps.all) {
        console.error('Sender agent cap reached', JSON.stringify({ scope: used >= caps.sender ? 'sender' : 'all', day }));
        this.agentCalls.senders.set(owner, used + 1);
      }
    }
    if (answering || !text || (state.clarify && !/^keep\s*[:=]/i.test(text))) return;
    return prepareSetup(text, now, this.config.agent || directReply.test(text) ? undefined : this.config.extract);
  }

  run(event: Event, now: number, prepared?: Prepared | Proposal, photo?: Photo): Result {
    if (event.kind !== 'message') return { replies: [] };
    if (event.source === 'linq') this.remember(event.speaker.handle);
    if (event.chat.group !== false) return { replies: [] };
    const owner = event.source === 'web' ? event.chat.id : `linq:${handleKey(event.speaker.handle)}`;
    const state = this.state(owner);
    const text = event.text.trim();
    const upper = text.toUpperCase();
    const copy = event.source === 'linq' ? catalog(handleKey(event.speaker.handle)) : en;
    const wrong = (used: number, max = 3) => max === 3 ? used === 1 ? copy['wrong-2'] : copy['wrong-1']
      : format(copy.wrong, { tries: triesLeft(copy, max - used), n: max - used });
    const hasAttachment = Boolean(event.attachments.length || event.nonTextParts);
    if (event.source !== 'linq' || !hasAttachment) photo = undefined;
    const result: Result = { replies: [] };
    const reply = (message: string, publicText = message) => result.replies.push({ text: message, publicText });
    const image = (name: Illustration) => result.replies.push(this.image(name));
    const codeReply = (template: string, code: string, fields = {}) =>
      reply(format(template, { ...fields, CODE: code }), format(template, { ...fields, CODE: '[code]' }));
    const question = (value: string, tries: number, from?: string) => {
      image('arrived');
      const prompt = (q: string, name?: string) => format(name ? copy.arrival : copy['arrival-anonymous'],
        { question: q, from: name ?? '', tries: triesLeft(copy, tries), n: tries });
      reply(prompt(value, from), prompt('[question]', from ? '[name]' : undefined));
    };
    const save = () => this.db.prepare('INSERT INTO drop_state VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET value = excluded.value')
      .run(owner, JSON.stringify(state));

    const draft = this.draft(owner, now);
    const clearDraft = () => this.db.prepare('DELETE FROM drop_drafts WHERE owner = ?').run(owner);
    const later = !draft && !hasAttachment && event.source === 'linq' ? this.laterNumber(state, text, now) : undefined;
    const lastDrop = later ? this.drop(state.last!.code) : undefined;
    if (later && lastDrop && lastDrop.owner === owner && lastDrop.expiry > now) {
      const setup = this.crypto.open<Gift>(lastDrop.sealed, lastDrop.id);
      result.input = 'To: [phone]';
      const known = this.db.prepare('SELECT 1 FROM drop_known WHERE hash = ?').get(this.handleHash(later));
      if (!known || this.isStopped('linq:' + later)) reply(copy['later-unknown']);
      else {
        const recipient = catalog(later);
        const sent = format(copy['later-sent'], { CODE: lastDrop.code });
        result.direct = {
          code: lastDrop.code, to: later, image: this.image('arrived').action.media.url,
          text: format(setup.from ? recipient['direct-invite'] : recipient['direct-invite-anonymous'], {
            from: setup.from ?? '', tail: recipient[setup.question ? 'direct-invite-tail' : 'direct-invite-noquestion-tail']
          }),
          success: { text: sent, publicText: format(copy['later-sent'], { CODE: '[code]' }) }
        };
        reply(copy['direct-failed']);
        delete state.last;
        save();
      }
      return result;
    }
    if (upper === 'STOP' && !hasAttachment) {
      if (draft) clearDraft();
      state.stopped = true;
      delete state.pending;
      delete state.clarify;
      this.db.prepare('DELETE FROM drop_inbox WHERE owner = ?').run(owner);
      save();
      return result;
    }
    if (event.source === 'linq' && !hasAttachment && !draft && languageWord.test(text) && !this.answers(state.pending, text)) {
      const handle = handleKey(event.speaker.handle);
      state.language = /^(?:english|영어)$/i.test(text) ? 'en' : 'ko';
      chooseLanguage(handle, state.language);
      save();
      result.input = text;
      if (!state.stopped && (state.mutedUntil ?? 0) <= now) reply(catalog(handle)['language-set']);
      return result;
    }
    if (event.source === 'web' && !state.stopped && (state.mutedUntil ?? 0) <= now) {
      const inbox = this.db.prepare('SELECT sealed FROM drop_inbox WHERE owner = ? ORDER BY rowid').all(owner);
      for (const row of inbox) result.replies.push(this.crypto.open<Reply>(String(row.sealed), owner));
      if (inbox.length) this.db.prepare('DELETE FROM drop_inbox WHERE owner = ?').run(owner);
    }
    // While a question waits and its answer is a word such as yes or OK, that word answers it and does not ask for another gift's question.
    const answersPending = directReply.test(text) && this.answers(state.pending, text);
    const directCode = event.source === 'linq' && !hasAttachment && !answersPending && directReply.test(text)
      ? this.latest(event.speaker.handle, now) : undefined;
    if (/^(?:🎁\s*)?(?:START|시작)$/u.test(upper) && !hasAttachment) {
      if (draft) clearDraft();
      delete state.stopped;
      delete state.pending;
      delete state.clarify;
      save();
      if (!directCode && (state.mutedUntil ?? 0) <= now) {
        result.input = 'START';
        reply((state.quietUntil ?? 0) > now ? copy['off-topic-last'] : copy.greeting);
      }
      if (!directCode) return result;
    }
    if (state.stopped || (state.mutedUntil ?? 0) > now) return result;

    if (hasAttachment && (event.source !== 'linq' || !photo || state.pending)) {
      result.input = event.attachments.length ? '[photo]' : state.pending ? '[answer]' : '[kept text]';
      reply(copy['non-image']);
      return result;
    }

    // An explicit command can leave an answer step. A bare token while pending is an answer.
    const command = directCode ? 'OPEN ' + directCode : hasAttachment ? '' : upper.replace(/^🎁\s*/u, '');
    const open = (state.pending ? new RegExp(`^(?:OPEN|UNWRAP|열기)\\s+(${codePattern})$`) : openCode).exec(command);
    const manage = manageCode.exec(hasAttachment ? '' : upper);
    const bare = !draft && !state.pending && !state.clarify && bareCode.test(command);
    if (open || bare) {
      if (draft) clearDraft();
      const code = open?.[1] ?? command;
      result.input = 'OPEN [code]';
      delete state.pending;
      delete state.clarify;
      const drop = this.drop(code);
      if (isBuiltIn(code) || code === 'VAULT') {
        state.pending = { code, id: code };
        if (isBuiltIn(code)) question(copy[builtIn[code].question], 3, 'from' in builtIn[code] ? builtIn[code].from : undefined);
        else reply(format(copy['vault-arrival'], { question: copy['vault-question'] }),
          format(copy['vault-arrival'], { question: '[question]' }));
      } else if (!drop || drop.source !== event.source || drop.expiry <= now) {
        state.guesses = (state.guesses ?? []).filter(at => at > now - hour);
        state.guesses.push(now);
        if (state.guesses.length >= 5) {
          state.mutedUntil = now + hour;
          state.guesses = [];
        } else {
          state.missed = now;
          reply(copy.missing);
        }
      } else if (drop.tries >= this.limit(drop)) {
        reply(copy['already-locked']);
      } else {
        const setup = this.crypto.open<Gift>(drop.sealed, drop.id);
        if (setup.opens !== undefined && setup.opens > now) {
          codeReply(copy.waiting, code, { stamp: stamp(copy, setup.opens, setup.zone) });
        } else if (setup.question) {
          state.pending = { code, id: drop.id };
          question(setup.question, (setup.maxTries ?? 3) - drop.tries, setup.from);
        } else {
          if (event.source === 'linq') state.got = true;
          result.releaseId = this.release(copy, setup, result.replies, now, drop);
        }
      }
      save();
    } else if (manage || (!hasAttachment && upper === 'MINE')) {
      if (draft) clearDraft();
      result.input = manage ? `${manage[1]} [code]` : 'MINE';
      if (manage) {
        const [, command, code] = manage;
        const drop = this.drop(code);
        if (!drop || drop.owner !== owner || drop.expiry <= now) reply(copy.missing);
        else if (command === 'CANCEL') {
          this.remove(drop);
          codeReply(copy.deleted, code);
        } else {
          this.db.prepare('UPDATE drops SET tries = 0 WHERE id = ?').run(drop.id);
          codeReply(copy.unlocked, code);
        }
      } else {
        const live = this.db.prepare('SELECT * FROM drops WHERE owner = ? AND expiry > ? AND releasing = 0 ORDER BY rowid').all(owner, now) as unknown as Drop[];
        const list = (redacted: boolean) => live.map(drop => {
          const setup = this.crypto.open<Gift>(drop.sealed, drop.id);
          const stateLabel = drop.tries >= (setup.maxTries ?? 3) ? copy['mine-locked'] : (setup.opens ?? 0) > now ? copy['mine-waiting'] : copy['mine-ready'];
          return `${redacted ? '[code]' : drop.code} · ${stateLabel}${setup.question ? ` · ${redacted ? '[question]' : setup.question}` : ''}\n${this.forwardText(drop, redacted)}`;
        }).join('\n') || copy['mine-empty'];
        reply(list(false), list(true));
      }
    } else if (state.pending) {
      result.input = '[answer]';
      const { code, id } = state.pending;
      const drop = this.drop(code);
      if (!isBuiltIn(code) && code !== 'VAULT' && (!drop || drop.id !== id || drop.expiry <= now)) {
        delete state.pending;
        reply(copy.missing);
      } else if (drop && drop.tries >= this.limit(drop)) {
        reply(copy['already-locked']);
      } else if (isBuiltIn(code) && state.pending.sampleTries === 3) {
        codeReply(copy['sample-locked'], code);
      } else if (Array.from(event.text).length > 60 || /[\r\n\u0085\u2028\u2029]/u.test(event.text)) {
        reply(this.answerOnly(state.pending, copy));
      } else {
        const answer = normalized(text);
        if (code === 'VAULT') {
          if (event.source === 'linq') this.count('vaultAttempts');
          if (timingSafeEqual(createHash('sha256').update(answer).digest(), this.vault)) {
            if (event.source === 'linq') this.count('vaultOpened');
            reply(format(copy.unwrapped, { note: copy['vault-note'] }), format(copy.unwrapped, { note: '[kept text]' }));
          } else reply(copy['vault-wrong']);
        } else if (isBuiltIn(code)) {
          const gift = builtIn[code];
          // XMAS is a gift for everyone: the third wrong answer opens it too, and the note gives the answer.
          if ((gift.answers as readonly string[]).includes(answer) || (code === 'XMAS' && state.pending.sampleTries === 2)) {
            delete state.pending;
            if (code === 'XMAS') {
              // The Christmas gift opens like a friend's gift on the phone: confetti, the note in invisible ink, the picture, then the invitation to wrap one back.
              const note = copy[gift.note];
              const linq = event.source === 'linq';
              const right = (gift.answers as readonly string[]).includes(answer);
              if (right) result.replies.push(this.right(copy, linq));
              const opened: Reply = { text: format(copy.unwrapped, { note }), publicText: format(copy.unwrapped, { note }) };
              if (linq) Object.defineProperty(opened, 'split', { enumerable: false, configurable: true, value: [
                { kind: 'text', text: copy['unwrapped-head'], ...(right ? {} : { screen: 'confetti' as const }) }, { kind: 'text', text: note, invisible: true }] });
              result.replies.push(opened);
              const picture: Reply = this.image('xmas');
              if (linq) Object.defineProperty(picture, 'split', { enumerable: false, configurable: true, value: [
                picture.action, { kind: 'text', text: copy['wrap-back'] }] });
              result.replies.push(picture);
              if (linq) {
                state.got = true;
                this.count('promoOpened');
              }
            } else this.release(copy, { content: copy[gift.note] }, result.replies, now);
          } else {
            state.pending.sampleTries = (state.pending.sampleTries ?? 0) + 1;
            if (state.pending.sampleTries === 3) {
              codeReply(copy['sample-locked'], code);
            } else if ('hint' in gift) {
              const left = { tries: triesLeft(copy, 3 - state.pending.sampleTries), n: 3 - state.pending.sampleTries };
              reply(format(copy['wrong-custom'], { ...left, text: copy[gift.hint] }));
            } else reply(wrong(state.pending.sampleTries));
          }
        } else if (drop) {
          const setup = this.crypto.open<Gift>(drop.sealed, drop.id);
          if (answer && setup.answer!.split('/').some(option => normalized(option) === answer)) {
            if (drop.source === 'web') delete state.pending;
            {
          if (event.source === 'linq') state.got = true;
          result.releaseId = this.release(copy, setup, result.replies, now, drop);
        }
          } else {
            const tries = drop.tries + 1;
            this.db.prepare('UPDATE drops SET tries = ? WHERE id = ?').run(tries, drop.id);
            const max = setup.maxTries ?? 3;
            if (tries >= max) {
              if (drop.source === 'linq') this.count('locked');
              this.notice(drop, 'locked', now);
              // What the sender set for failure goes out in place of the lock picture.
              if (setup.failText) reply(setup.failText, '[fail text]');
              if (setup.failPhoto && drop.source === 'linq') result.replies.push({ text: '[photo]', publicText: '[photo]', action: { kind: 'dropPhoto', fail: code } });
              codeReply(copy.locked, code);
            } else if (setup.wrongReply) {
              const left = { tries: triesLeft(copy, max - tries), n: max - tries };
              reply(format(copy['wrong-custom'], { ...left, text: setup.wrongReply }), format(copy['wrong-custom'], { ...left, text: '[hint]' }));
            } else reply(wrong(tries, max));
          }
        }
      }
      save();
    } else {
      if (!hasAttachment && !draft && this.afterMiss(state, text, now)) {
        delete state.missed;
        save();
        result.input = '[answer]';
        reply(copy['missing-answer']);
        return result;
      }
      if (state.missed !== undefined) { delete state.missed; save(); }
      const previous = draft?.setup;
      const answering = previous?.needsAnswer || (previous?.question && !previous.answer);
      result.input = photo ? '[photo]' : answering ? '[answer]' : '[kept text]';
      let setup: Gift | undefined;
      if (draft) this.db.prepare('UPDATE drop_drafts SET expiry = ? WHERE owner = ?').run(now + setupWindow, owner);
      const proposal = prepared && 'proposal' in prepared ? prepared : undefined;
      const update = proposal && applyProposal(proposal.proposal, previous, text, Boolean(photo), now, this.config.lineEnd);
      if (update === 'invalid-number' || (!answering && invalidDestination(text))) {
        result.input += ' To: [phone]';
        reply(copy['invalid-number']);
        return result;
      }
      const complete = prepared && 'content' in prepared && prepared.question && prepared.answer;
      if (!photo && !proposal && !complete && (state.quietUntil ?? 0) > now) return result;
      // Noise is text the agent marked off-topic; it gets fixed copy, never a model answer. Five noise texts in a row, or twelve
      // texts in a row that move no gift forward, lock the agent for this sender for a day. Returns true when it replied.
      const noise = (offtopic: boolean) => {
        state.offTopic = (state.offTopic ?? 0) + (offtopic ? 1 : 0);
        state.idle = (state.idle ?? 0) + 1;
        const locked = state.offTopic >= 5 || state.idle >= 12;
        if (locked) {
          delete state.offTopic;
          delete state.idle;
          state.quietUntil = now + 24 * hour;
          reply(copy['off-topic-last']);
        } else if (offtopic) reply(state.told ? copy['off-topic'] : copy.howto);
        if (offtopic) state.told = true;
        save();
        return locked || offtopic;
      };
      const progress = () => { if (state.offTopic || state.idle) { delete state.offTopic; delete state.idle; save(); } };
      const none = upper === 'NONE' && Boolean(previous || photo);
      if (proposal && !update) {
        // An agent answer the checks reject moves nothing forward either.
        if (noise(false)) return result;
        reply(!previous?.content && !previous?.photo ? copy['needs-content'] :
          answering ? copy['ask-answer'] : previous.photo && !previous.question ? copy['photo-received'] : copy.clarify);
        return result;
      }
      if (update) {
        if (update.action === 'discard' || update.action === 'other') {
          if (update.action === 'discard') clearDraft();
          else if (previous) {
            previous.messages = update.gift.messages;
            this.db.prepare('UPDATE drop_drafts SET sealed = ? WHERE owner = ?').run(this.crypto.seal(previous, owner), owner);
          }
          if (update.action === 'other' && noise(update.offtopic)) return result;
          if (update.action === 'other' && update.reply.trim()) reply(update.reply, '[reply]');
          if (update.action === 'discard') progress();
          else if (update.action !== 'other' && update.reply.trim()) reply(update.reply, '[reply]');
          return result;
        }
        const core = (d?: typeof previous) => JSON.stringify({ ...d, content: d?.content ?? '', messages: undefined });
        if (update.action === 'update' && !photo && core(update.gift) === core(previous)) {
          if (noise(update.offtopic)) return result;
        } else progress();
        setup = update.gift;
      } else if (prepared && 'content' in prepared && prepared.question && prepared.answer) {
        setup = { ...previous, ...prepared, content: prepared.content || previous?.content || '' };
        delete setup.needsAnswer;
      } else if (none) {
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
        const parsed = state.clarify && !/^keep\s*[:=]/i.test(text) ? undefined :
          prepared && 'content' in prepared ? prepared : parseSetup(text, now);
        if (parsed) {
          setup = { ...previous, ...parsed, content: parsed.content || previous?.content || '' };
          if (parsed.question && !parsed.answer) delete setup.answer;
        }
      }
      if (setup?.from) result.input += ' From: [name]';
      if (setup?.to) result.input += ' To: [phone]';
      const forFail = Boolean(photo && update && typeof update === 'object' && update.failPhoto);
      const swapped = Boolean(photo && !forFail && previous?.photo);
      if (setup && photo) setup[forFail ? 'failPhoto' : 'photo'] = randomBytes(16).toString('hex');
      // Keep large ciphertext out of list, sweep and answer queries. The only
      // copy follows the draft into the gift and cascades on either deletion.
      const savePhoto = (value: Gift, code?: string) => {
        for (const [table, id, fresh] of [['drop_photos', value.photo, photo && !forFail], ['drop_extras', value.failPhoto, forFail]] as const) {
          if (!id) continue;
          if (fresh && photo) {
            this.db.prepare(`INSERT OR REPLACE INTO ${table} (id, sealed, draft, gift) VALUES (?, ?, ?, ?)`)
              .run(id, this.crypto.seal(photo, 'photo:' + id), code ? null : owner, code ?? null);
          } else if (code) {
            this.db.prepare(`UPDATE ${table} SET draft = NULL, gift = ? WHERE id = ? AND draft = ?`).run(code, id, owner);
          }
        }
      };
      const saveDraft = (value: Gift) => {
        if (!update) value.messages = [...previous?.messages ?? [], text];
        delete state.clarify;
        save();
        this.db.prepare(`INSERT INTO drop_drafts VALUES (?, ?, ?) ON CONFLICT(owner)
          DO UPDATE SET sealed = excluded.sealed, expiry = excluded.expiry`)
          .run(owner, this.crypto.seal(value, owner), now + setupWindow);
        savePhoto(value);
      };
      const defaultExpiry = setup?.opens === undefined ? now + week : Math.max(now + week, setup.opens + 72 * hour);
      const expiry = Math.min(defaultExpiry, this.config.lineEnd ?? Infinity);
      const options = setup?.answer?.split('/').map(option => option.trim());
      const invalid = options?.some(option => !normalized(option) || Array.from(option).length > 60 || /[\r\n\u0085\u2028\u2029]/u.test(option));
      if (options?.some(option => commands.has(normalized(option)))) {
        reply(copy['command-answer']);
      } else if (!setup) {
        if (!state.clarify) {
          state.clarify = true;
          reply(copy.clarify);
        } else {
          delete state.clarify;
          reply(copy['unreadable']);
        }
        save();
      } else if (Array.from(setup.content).length > 500) reply(copy['length']);
      else if (setup.opens !== undefined && setup.opens >= expiry) {
        reply(format(copy['too-late'], { stamp: stamp(copy, expiry - 60_000) }));
      } else if (expiry <= now) reply(copy['ended']);
      else if (update?.action === 'update') {
        saveDraft(setup);
        reply(update.reply, '[reply]');
      } else if (setup.needsAnswer || (setup.question && (!setup.answer || invalid))) {
        delete setup.answer;
        saveDraft(setup);
        if (swapped) reply(copy['photo-swapped']);
        reply(copy['ask-answer']);
      } else if (!setup.content && !setup.photo) {
        saveDraft(setup);
        reply(copy['needs-content']);
      } else if (setup.photo && !setup.question && !none && !update) {
        saveDraft(setup);
        reply(swapped ? copy['photo-swapped'] : copy['photo-received']);
      } else {
        delete state.clarify;
        save();
        delete setup.messages;
        const codeSpace = alphabet.length ** 4;
        if (Number(this.db.prepare('SELECT count(*) AS n FROM drop_codes').get()!.n) >= codeSpace) {
          reply(copy['full']);
          return result;
        }
        let code: string;
        do { code = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join(''); } while (!this.db.prepare('INSERT OR IGNORE INTO drop_codes VALUES (?)').run(code).changes);
        const id = randomBytes(16).toString('hex');
        this.db.prepare('INSERT INTO drops (code,id,owner,chat,source,sealed,expiry,tries) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
          .run(code, id, owner, event.chat.id, event.source, this.crypto.seal(setup, id), expiry);
        savePhoto(setup, code);
        if (draft) clearDraft();
        if (event.source === 'linq') {
          this.count('kept');
          // Returning use: a sender's second gift, and the first gift from someone who unwrapped one here.
          state.wraps = (state.wraps ?? 0) + 1;
          if (state.wraps === 2) this.count('returned');
          if (state.got && !state.back) { state.back = true; this.count('wrappedBack'); }
        }
        if (event.source === 'linq') { state.last = { code, at: now }; save(); }
        const to = event.source === 'linq' ? setup.to : undefined;
        const known = to && this.db.prepare('SELECT 1 FROM drop_known WHERE hash = ?').get(this.handleHash(to));
        const forward = event.source === 'web' ? copy['web-forward']
          : !to ? copy.forward : known ? copy['direct-failed'] : copy['direct-unknown-line'];
        const confirmation = (redacted: boolean, line = forward) => format(copy.wrapped, {
          CODE: redacted ? '[code]' : code,
          opening: setup.question ? format(copy['wrapped-question'], {
            question: redacted ? '[question]' : setup.question,
            answers: redacted ? '[answer]' : options!.join(copy['answer-join'])
          }) : copy['wrapped-noquestion-sentence'],
          from: setup.from ? format(copy['wrapped-from'], { from: redacted ? '[name]' : setup.from }) : '',
          inside: (setup.photo ? setup.content ? copy['inside-both'] : copy['inside-photo'] : '') +
            (setup.wrongReply ? format(copy['wrapped-wrong'], { text: redacted ? '[hint]' : setup.wrongReply }) : '') +
            (setup.failText ? format(copy['wrapped-fail-text'], { text: redacted ? '[fail text]' : setup.failText }) : '') +
            (setup.failPhoto ? copy['wrapped-fail-photo'] : '') +
            (setup.question && setup.maxTries && setup.maxTries !== 3 ? format(copy['wrapped-tries'], { n: setup.maxTries }) : ''),
          schedule: setup.opens !== undefined ? format(copy['opens-after'], { stamp: stamp(copy, setup.opens, setup.zone) }) : '',
          stamp: stamp(copy, expiry), forward: line
        });
        if (to && known && !this.isStopped('linq:' + to)) {
          const sent = copy['direct-sent-line'];
          const recipient = catalog(to);
          result.direct = {
            code, to, image: this.image('arrived').action.media.url,
            text: format(setup.from ? recipient['direct-invite'] : recipient['direct-invite-anonymous'], {
              from: setup.from ?? '', tail: recipient[setup.question ? 'direct-invite-tail' : 'direct-invite-noquestion-tail']
            }),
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

  private answerOnly(pending: NonNullable<State['pending']>, copy: Catalog) {
    if (pending.code === 'VAULT') return copy['vault-answer'];
    const drop = isBuiltIn(pending.code) ? undefined : this.drop(pending.code);
    const used = isBuiltIn(pending.code) ? pending.sampleTries : drop?.tries;
    const left = Math.max(0, (drop ? this.limit(drop) : 3) - (used ?? 0));
    return format(copy['answer-only'], { tries: triesLeft(copy, left) });
  }

  settleRelease(id: string, recipient: string, outcome: 'accepted' | 'failed' | 'uncertain' | 'note' | 'photo', now: number) {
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
      this.notice(drop, 'partial', now, outcome);
    } else if (outcome === 'uncertain') {
      this.notice(drop, 'uncertain', now);
    }
  }

  private release(copy: Catalog, setup: Gift, replies: Reply[], now: number, drop?: Drop) {
    if (drop?.source === 'linq') {
      this.db.prepare('UPDATE drops SET releasing = 1 WHERE id = ?').run(drop.id);
    } else if (drop) {
      this.remove(drop);
      this.opened(drop, now);
    }
    // A right answer is told first; confetti rides on that bubble, or on the opening line when there was no question.
    const linq = drop?.source === 'linq';
    if (setup.question || !drop) replies.push(this.right(copy, linq));
    if (!setup.content && !setup.question) replies.push({ text: copy['unwrapped-head'], publicText: copy['unwrapped-head'] });
    if (setup.content && drop?.source === 'linq') {
      // On the phone the opening line arrives with confetti and the note in invisible ink, to be rubbed open.
      const reply: Reply = { text: format(copy.unwrapped, { note: setup.content }), publicText: format(copy.unwrapped, { note: '[kept text]' }) };
      Object.defineProperty(reply, 'split', { enumerable: false, configurable: true, value: [
        { kind: 'text', text: copy['unwrapped-head'], ...(setup.question ? {} : { screen: 'confetti' as const }) }, { kind: 'text', text: setup.content, invisible: true }] });
      replies.push(reply);
    } else if (setup.content) replies.push({ text: format(copy.unwrapped, { note: setup.content }), publicText: format(copy.unwrapped, { note: '[kept text]' }) });
    if (setup.photo) replies.push({ text: '[photo]', publicText: '[photo]', action: { kind: 'dropPhoto' } });
    if (drop?.source === 'linq') {
      // The last bubble of an unwrap on the phone invites a gift back. It rides on the last reply so records keep one entry per part.
      const last = replies.at(-1)! as Reply & { split?: OutboundAction[] };
      const parts = last.split ?? [last.action as OutboundAction ?? { kind: 'text', text: last.text }];
      Object.defineProperty(last, 'split', { enumerable: false, configurable: true, value: [...parts, { kind: 'text', text: copy['wrap-back'] }] });
    }
    return drop?.source === 'linq' ? drop.id : undefined;
  }
}
