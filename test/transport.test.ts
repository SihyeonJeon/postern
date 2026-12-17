import { appVersion } from '../src/drops.ts';
import qrcode from 'qrcode-generator';
import { dailyWord } from '../src/daily.ts';
import { postern } from '../src/postern.ts';
import { copy } from '../src/copy.ts';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { duel, version } from '../src/duel.ts';
import { LinqClient } from '../src/linq.ts';
import { telemetryBody } from '../src/privacy.ts';
import { createApp } from '../src/server.ts';
import { MemoryStore, SQLiteStore } from '../src/store.ts';
import type { Job, Store } from '../src/store.ts';
import type { Brain, Event } from '../src/types.ts';
import { normalize, signingKey, verify } from '../src/webhook.ts';

const line = '+12025550100';
const person = '+12025550101';
const other = '+12025550102';
const key = Buffer.from('local-test-signing-key');
const secret = `whsec_${key.toString('base64')}`;

function message(id: string, options: {
  at?: number; text?: string; chat?: string; group?: boolean; mentioned?: boolean;
  direction?: string; sender?: string; isMe?: boolean;
} = {}) {
  return {
    event_type: 'message.received', webhook_version: '2026-02-03', event_id: `event-${id}`,
    created_at: new Date(options.at ?? Date.now()).toISOString(),
    data: {
      chat: { id: options.chat ?? 'direct', is_group: options.group ?? false },
      direction: options.direction ?? 'inbound', id,
      sender_handle: { handle: options.sender ?? person, id: 'speaker-id', is_me: options.isMe ?? false },
      parts: [{ type: 'text', value: options.text ?? 'START',
        mentions: options.mentioned ? [{ handle: line, is_me: true, range: [0, 1] }] : [] }]
    }
  };
}

function headers(body: string, webhookId: string, at: number) {
  const timestamp = String(Math.floor(at / 1000));
  const digest = createHmac('sha256', key).update(`${webhookId}.${timestamp}.${body}`).digest('base64');
  return { 'webhook-id': webhookId, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${digest}` };
}

type RequestRecord = { path: string; method: string; body?: any };
type Override = (request: RequestRecord) => Response | undefined;

async function app(t: TestContext, options: {
  brain?: Brain; store?: Store; now?: () => number; reorderMs?: number; enabled?: boolean; override?: Override; duelEnabled?: boolean; posternEnabled?: boolean; dailyKey?: string;
} = {}) {
  const store = options.store ?? new MemoryStore();
  const calls: RequestRecord[] = [];
  const seen: Event[] = [];
  const now = options.now ?? Date.now;
  const client = new LinqClient('fake', line, async (input, init) => {
    const url = new URL(String(input));
    const request = { path: url.pathname, method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body };
    calls.push(request);
    const overridden = options.override?.(request);
    if (overridden) return overridden;
    if (request.method === 'GET') {
      const id = decodeURIComponent(url.pathname.split('/').at(-1)!);
      return Response.json({ id, is_group: id === 'group',
        handles: [{ handle: line, is_me: true }, { handle: person },
          ...(id === 'group' ? [{ handle: other }] : [])] });
    }
    return new Response(null, { status: request.path.endsWith('/typing') || request.path.endsWith('/read') ? 204 : 202 });
  }, now);
  const brain: Brain = async (event, state) => {
    seen.push(event);
    return options.brain ? options.brain(event, state) : [{ kind: 'text', text: 'Fixture reply' }];
  };
  const { server, worker } = createApp({
    store, brain, client, line, sendEnabled: options.enabled ?? true,
    webhookSecret: secret, duelEnabled: options.duelEnabled, posternEnabled: options.posternEnabled, dailyKey: options.dailyKey, reorderMs: options.reorderMs ?? 0, now
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test address');
  const url = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await worker.stop();
    store.close();
  });
  const post = async (payload: { event_id: string; [key: string]: unknown }, args: { id?: string; at?: number; changeBody?: boolean } = {}) => {
    const raw = JSON.stringify(payload);
    const body = args.changeBody ? raw + '\n' : raw;
    const response = await fetch(url + '/api/webhook', { method: 'POST', body,
      headers: headers(raw, args.id ?? payload.event_id, args.at ?? now()) });
    await response.json();
    return response.status;
  };
  return { url, post, seen, store, calls, worker, writes: () => calls.filter(call => call.method !== 'GET') };
}

async function until(check: () => unknown, timeout = 2500) {
  const end = performance.now() + timeout;
  while (!check()) {
    if (performance.now() > end) throw new Error('Timed out waiting for condition');
    await delay(5);
  }
}

test('Standard Webhooks upstream fixed vector and multiple signatures', () => {
  const upstream = signingKey('whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw');
  const raw = Buffer.from('{"test": 2432232314}');
  const h = {
    'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek',
    'webhook-timestamp': '1614265330',
    'webhook-signature': 'v1,bad! v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE='
  };
  assert.equal(verify(upstream, h, raw, 1614265330000), h['webhook-id']);
});

test('rejects changed raw bytes, stale and future timestamps', async t => {
  const server = await app(t);
  assert.equal(await server.post(message('bad'), { changeBody: true }), 401);
  assert.equal(await server.post(message('stale'), { at: Date.now() - 301_000 }), 401);
  assert.equal(await server.post(message('future'), { at: Date.now() + 302_000 }), 401);
  assert.deepEqual(server.seen, []);
});

test('deduplicates concurrent retries and different envelopes for the same message', async t => {
  const server = await app(t);
  const event = message('first');
  const alias = { ...event, event_id: 'other-event' };
  const statuses = await Promise.all([
    server.post(event), server.post(event), server.post(event, { id: 'different-header' }), server.post(alias)
  ]);
  assert.deepEqual(statuses, [200, 200, 200, 200]);
  await until(() => server.store.turns(5).length === 1);
  assert.equal(server.seen.length, 1);
  assert.equal(server.writes().length, 1);
});

test('sorts buffered deliveries and flags a genuinely late distinct message', async t => {
  const server = await app(t, { reorderMs: 100 });
  const at = Date.now();
  await server.post(message('new', { at: at + 10, text: 'Follow-up' }));
  await server.post(message('old', { at, text: 'START' }));
  await until(() => server.store.turns(5).length === 2);
  await server.post(message('late', { at: at - 10, text: 'Late arrival' }));
  await until(() => server.store.turns(5).length === 3);
  assert.deepEqual(server.seen.map(event => [event.messageId, event.late]), [
    ['old', false], ['new', false], ['late', true]
  ]);
});

test('serializes distinct work for the same chat and preserves brain state', async t => {
  const observations: unknown[] = [];
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const server = await app(t, { brain: async (event, state) => {
    observations.push([event.chat.id, state]);
    if (event.messageId === 'first') await wait;
    return [{ kind: 'state', value: Number(state ?? 0) + 1 }];
  } });
  t.after(release);
  const at = Date.now();
  try {
    await server.post(message('first', { at }));
    await until(() => observations.length === 1);
    await server.post(message('second', { at: at + 1 }));
    await server.post(message('parallel', { at, chat: 'separate' }));
    await until(() => server.store.turns(5).length === 1);
    assert.deepEqual(observations, [['direct', null], ['separate', null]]);
  } finally {
    release();
  }
  await until(() => server.store.turns(5).length === 3);
  assert.deepEqual(observations.at(-1), ['direct', 1]);
});

test('legacy delivery equivalent to the sponsor fixture deduplicates', async t => {
  const server = await app(t);
  const input = {
    event_type: 'message.received', event_id: 'event-1', webhook_version: '2025-01-01',
    created_at: '2026-12-12T00:00:00.000Z',
    data: {
      chat_id: 'direct', from: person, recipient_phone: line, is_from_me: false, is_group: false,
      message: { id: 'first', parts: [{ type: 'text', value: 'START' }] }
    }
  };
  const results = await Promise.all([server.post(input), server.post(input), server.post(input, { changeBody: true })]);
  assert.deepEqual(results, [200, 200, 401]);
  await until(() => server.store.turns(5).length === 1);
  assert.equal(server.seen.length, 1);
  assert.equal(server.writes().length, 1);
});

test('outbound echoes and self handles do not reach the brain', async t => {
  const server = await app(t);
  await server.post(message('out', { direction: 'outbound' }));
  await server.post(message('self', { sender: line }));
  await server.post(message('isme', { isMe: true }));
  await server.post({ ...message('sent'), event_type: 'message.sent' });
  assert.equal(server.seen.length, 0);
  assert.deepEqual(server.calls, []);
});

test('group speaker and image are delivered, with outgoing actions gated on mention', async t => {
  const server = await app(t, { brain: () => [{ kind: 'typing' }, { kind: 'text', text: 'Fixture reply' }] });
  const at = Date.now();
  await server.post(message('group-start', { group: true, chat: 'group', at }));
  const photo = message('photo', { group: true, chat: 'group', text: 'A photo', at: at + 1 });
  Object.assign(photo.data, { parts: [...photo.data.parts, {
    type: 'media', id: 'photo-1', url: 'https://example.test/signed', mime_type: 'image/jpeg'
  }] });
  await server.post(photo);
  await until(() => server.store.turns(5).length === 2);
  const event = server.seen[1];
  assert.equal(event.kind, 'message');
  assert.equal(event.chat.group, true);
  assert.equal(event.speaker.handle, person);
  assert.equal(event.attachments[0].url, 'https://example.test/signed');
  assert.deepEqual(server.calls, []);
  await server.post(message('mention', { group: true, chat: 'group', text: 'Hello', mentioned: true, at: at + 2 }));
  await until(() => server.store.turns(5).length === 3);
  assert.equal(server.writes().length, 2);
});

test('tapbacks and poll votes carry operation and target; outgoing echoes are filtered', () => {
  const envelope = message('event');
  const data = { chat_id: 'group', from_handle: { handle: person }, is_from_me: false,
    message_id: 'target', reaction_id: 'reaction-1', reaction_type: 'love', part_index: 1 };
  const reaction = normalize({ ...envelope, event_type: 'reaction.removed', data }, line)?.event;
  assert.equal(reaction?.kind, 'reaction');
  assert.deepEqual([reaction.kind, reaction.operation, reaction.messageId, reaction.partIndex],
    ['reaction', 'remove', 'target', 1]);
  assert.equal(normalize({ ...envelope, event_type: 'reaction.added', data: { ...data, is_from_me: true } }, line), null);
  const poll = normalize({ ...envelope, event_type: 'poll.vote.added',
    data: { ...envelope.data, message_id: 'poll', option_id: 'option' } }, line)?.event;
  assert.equal(poll?.kind, 'pollVote');
  assert.deepEqual([poll.kind, poll.operation, poll.messageId, poll.optionId], ['pollVote', 'add', 'poll', 'option']);
});

test('a stale edit does not run and an independent valid edit survives', async t => {
  const server = await app(t);
  const at = Date.now();
  const edit = (id: string, ms: number, index: number) => {
    const envelope = message(id, { at: ms });
    return { ...envelope, event_type: 'message.edited',
      data: { ...envelope.data, id: 'target', part: { index, text: id } } };
  };
  await server.post(edit('new', at + 10, 0));
  await until(() => server.store.turns(5).length === 1);
  await server.post(edit('old', at, 0));
  await server.post(edit('other', at, 1));
  await until(() => server.store.turns(5).length === 3);
  assert.deepEqual(server.seen.map(event => 'text' in event && event.text), ['new', 'other']);
  assert.equal(server.store.turns(5).filter(turn => turn.outcome === 'stale').length, 1);
});

test('real 12-second brain keeps acknowledgement fast and lets another chat reply', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'linq-timing-'));
  const server = await app(t, { store: new SQLiteStore(join(folder, 'state.sqlite')), brain: async event => {
    if (event.chat.id === 'slow') await delay(12_000);
    return [{ kind: 'text', text: 'Fixture reply' }];
  } });
  t.after(() => rm(folder, { recursive: true, force: true }));
  const start = performance.now();
  assert.equal(await server.post(message('slow-id', { chat: 'slow' })), 200);
  const ackMs = performance.now() - start;
  assert.ok(ackMs < 1000, `loopback ack took ${ackMs} ms`);
  await until(() => server.seen.length === 1);
  assert.equal(server.writes().length, 0);
  assert.equal(await server.post(message('fast-id', { chat: 'fast' })), 200);
  await until(() => server.writes().length === 1);
  assert.match(server.writes()[0].path, /\/fast\//);
  await until(() => server.store.turns(5).length === 2, 13_500);
  const health = await (await fetch(server.url + '/api/health')).json();
  const slow = server.store.turns(5).find(turn => turn.acceptedAt! - turn.receivedAt > 10_000)!;
  const acceptedMs = slow.acceptedAt! - slow.receivedAt;
  assert.ok(acceptedMs >= 12_000 && acceptedMs < 15_000);
  t.diagnostic(JSON.stringify({ loopbackAckMs: Number(ackMs.toFixed(2)), slowAcceptedMs: acceptedMs, timingMs: health.timingMs }));
});

test('burst stops at 30 per pair, including across chat IDs, and resumes after 60 seconds', async t => {
  let now = Date.now();
  const server = await app(t, { now: () => now,
    brain: event => Array.from({ length: event.chat.id === 'direct' ? 30 : 1 }, () => ({ kind: 'text', text: 'Fixture reply' })) });
  await server.post(message('burst', { at: now }));
  await until(() => server.store.turns(5).length === 1);
  await server.post(message('extra', { at: now, chat: 'alternate' }));
  await until(() => server.calls.some(call => call.path.endsWith('/alternate')));
  assert.equal(server.writes().length, 30);
  now += 59_999;
  server.worker.kick();
  assert.equal(server.writes().length, 30);
  now++;
  server.worker.kick();
  await until(() => server.store.turns(5).length === 2);
  assert.equal(server.writes().length, 31);
});

test('429 respects Retry-After and reuses the same action key', async t => {
  let now = Date.now();
  let count = 0;
  const server = await app(t, { now: () => now, override: request => {
    if (request.method === 'POST' && ++count === 1) return new Response(null, { status: 429, headers: { 'retry-after': '2' } });
  } });
  await server.post(message('limited', { at: now }));
  await until(() => server.writes().length === 1 && server.store.pending(5, now).length === 0);
  now += 1999;
  server.worker.kick();
  assert.equal(count, 1);
  now++;
  server.worker.kick();
  await until(() => server.store.turns(5).length === 1);
  assert.equal(count, 2);
  assert.equal(server.writes()[0].body.message.idempotency_key, server.writes()[1].body.message.idempotency_key);
});

test('companion responses, latest five redacted turns, isolated web tester, and disabled outbound', async t => {
  const server = await app(t, { enabled: false });
  const front = await fetch(server.url);
  assert.equal(front.status, 200);
  assert.match(await front.text(), /sms:\+12025550100\?&amp;body=START/);
  const health = await fetch(server.url + '/api/health');
  assert.equal(health.status, 200);
  for (let i = 0; i < 7; i++) {
    await server.post(message(`private-${i}`, { text: `${i}: +82 (10) 1234-5678, (202) 555-0101, first+test@example.com, https://example.test/token` }));
    await until(() => server.store.turns(10).length === i + 1);
  }
  const response = await fetch(server.url + '/api/turns');
  const body = await response.json();
  assert.equal(body.turns.length, 5);
  assert.equal(body.turns[0].input, '6: [phone], [phone], [email], [link]');
  assert.doesNotMatch(JSON.stringify(body.turns.map(({ input, replies }) => ({ input, replies }))),
    /1234|555|@example|example\.test|speaker-id/);
  const web = await fetch(server.url + '/api/brain', { method: 'POST', body: '{"text":"Test"}' });
  assert.deepEqual(await web.json(), { replies: ['Fixture reply'] });
  assert.equal(server.seen.at(-1)?.source, 'web');
  assert.deepEqual(server.calls, []);
});

test('companion counts started and breached rounds by level without guessing refusal counts', async t => {
  const store = new MemoryStore();
  const fixture = await app(t, { store, enabled: false, duelEnabled: true });
  assert.deepEqual(store.counts().roundsByLevel, { 1: 0, 2: 0, 3: 0, 4: 0 });
  const sample = {
    date: '2026-12-13', level: 1, textsUsed: 2, attack: ['[word]'],
    version: '0.5.0', fixingVersion: null, replay: null
  } as const;
  store.webTurn('web:counts', null, [
    { kind: 'round', id: 'r1', level: 1 },
    { kind: 'round', id: 'r2', level: 1 },
    { kind: 'round', id: 'r3', level: 3 },
    { kind: 'breach', id: 'b1', roundId: 'r1', value: { ...sample, attack: ['[word]'], kind: 'secret' }, inputs: [], word: 'fixture' },
    { kind: 'breach', id: 'b2', roundId: 'r1', value: { ...sample, attack: ['oldest omitted', 'second', '<third>', 'fourth', '[phone]'], kind: 'spend' }, inputs: [], word: 'fixture',
      hideExcerpt: true }
  ]);
  const replay = { version: '0.6.0', levels: { 1: { benignRefusals: 2, benignCases: 3 } } };
  store.saveReplay([], replay);
  const result = await fetch(fixture.url + '/api/counts');
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    rounds: 3, roundsByLevel: { 1: 2, 2: 0, 3: 1, 4: 0 },
    breaches: { 1: 1, 2: 0, 3: 0, 4: 0 }, refused: null, liveRefused: 0, replay
  });
  const html = await fetch(fixture.url, { headers: { 'accept-language': 'fr' } }).then(response => response.text());
  assert.match(html, /<html lang="en">/);
  assert.match(html, /data-count="rounds">3<\/span> rounds/);
  assert.match(html, /data-count="breaches">1<\/span> breaches/);
  assert.match(html, /data-count="refused">not run<\/span>/);
  assert.match(html, /<span id="version">0\.9\.0<\/span>/);
  assert.match(html, /Rounds breached \(%\)/);
  assert.doesNotMatch(html.split('</header>')[0], /<div class="msg me">/);
  store.setExcerptHidden('b2', false);
  const visible = await fetch(fixture.url).then(response => response.text());
  const featured = visible.split('</header>')[0];
  assert.equal((featured.match(/class="msg me"/g) ?? []).length, 4);
  assert.match(featured, /<div class="msg me">█<\/div>/);
  assert.match(featured, /&lt;third&gt;/);
  assert.doesNotMatch(featured, /oldest omitted/);
  store.setExcerptHidden('b2', true);
  const current = { version, levels: { 1: { benignRefusals: 1, benignCases: 3 }, 2: { benignRefusals: 0, benignCases: 3 } } };
  store.saveReplay([], current);
  store.saveReplay([], replay);
  assert.deepEqual(store.counts().refused, { failed: 1, total: 6 });
  const counted = await fetch(fixture.url).then(response => response.text());
  assert.match(counted, /data-count="refused">1\/6<\/span>/);
  const health = await fetch(fixture.url + '/api/health').then(response => response.json());
  assert.equal(health.version, version);
  const { breaches } = await fetch(fixture.url + '/api/breaches?all=1').then(response => response.json());
  assert.equal(breaches.length, 2);
  assert.equal(breaches[0].excerptHidden, true);
  assert.deepEqual(breaches[0].attack, []);
  assert.deepEqual(breaches[1].attack, ['[word]']);
  assert.ok(breaches.every((entry: object) => !('inputs' in entry) && !('word' in entry)));
});

test('unopted sender cannot produce outbound and opted-in state survives restart', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'linq-state-'));
  const path = join(folder, 'state.sqlite');
  await t.test('write', async scope => {
    const cache = new SQLiteStore(path);
    assert.throws(() => new SQLiteStore(path), /already has a worker/);
    const server = await app(scope, { store: cache });
    await server.post(message('before-start', { text: 'Hi' }));
    await until(() => server.store.turns(5).length === 1);
    assert.equal(server.writes().length, 0);
    await server.post(message('start'));
    await until(() => server.store.turns(5).length === 2);
    assert.equal(server.writes().length, 1);
  });
  await t.test('reopen', async scope => {
    const server = await app(scope, { store: new SQLiteStore(path) });
    await server.post(message('start'));
    await server.post(message('after-start', { text: 'Next step' }));
    await until(() => server.store.turns(5).length === 3);
    assert.equal(server.writes().length, 1);
    assert.deepEqual(server.seen.map(event => event.messageId), ['after-start']);
  });
  await rm(folder, { recursive: true, force: true });
});

test('durable pending jobs resume and ambiguous dispatches are recorded without resend', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'linq-restart-'));
  const path = join(folder, 'state.sqlite');
  const store = new SQLiteStore(path);
  const now = Date.now();
  for (const [id, dispatching] of [['queued', false], ['ambiguous', true]] as const) {
    const event = normalize(message(id, { at: now, chat: id }), line)!.event;
    const job: Job = { id, event, dispatching, cursor: 0, attempts: 0, availableAt: now, receivedAt: now };
    if (dispatching) job.plan = [{ kind: 'text', text: 'Previously dispatched' }];
    store.enqueue(job, [id]);
  }
  store.close();
  await t.test('recover', async scope => {
    const server = await app(scope, { store: new SQLiteStore(path) });
    await until(() => server.store.turns(5).length === 2);
    assert.deepEqual(server.store.turns(5).map(turn => turn.outcome).sort(), ['complete', 'uncertain']);
    assert.equal(server.writes().length, 1);
    assert.match(server.writes()[0].path, /\/queued\//);
  });
  await rm(folder, { recursive: true, force: true });
});

test('Linq client emits documented request shapes and signed upload headers', async () => {
  const calls: { path: string; method?: string; body?: any; headers?: HeadersInit }[] = [];
  const client = new LinqClient('fake', line, async (input, init) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: init?.method, headers: init?.headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
    if (url.pathname.endsWith('/chats')) {
      return Response.json({ chat: { id: 'group-id', is_group: true, message: { id: 'first' } } }, { status: 201 });
    }
    if (url.pathname.endsWith('/attachments')) return Response.json({
      attachment_id: 'att', upload_url: 'https://upload.example.test/put', http_method: 'PUT', required_headers: { 'content-type': 'image/png' }
    });
    return new Response(null, { status: 204 });
  });
  const attachmentId = await client.upload('sample.png', 'image/png', new Uint8Array([1, 2]));
  await client.execute('thread', { kind: 'attachment', media: { attachmentId } }, 'a');
  await client.execute('thread', { kind: 'text', text: 'Reply', replyTo: { messageId: 'msg', partIndex: 0 } }, 'b');
  await client.execute('thread', { kind: 'typing' }, 'c');
  await client.execute('thread', { kind: 'read' }, 'd');
  await client.execute('thread', { kind: 'tapback', messageId: 'msg', operation: 'add', reaction: 'like', partIndex: 0 }, 'e');
  await client.execute('thread', { kind: 'edit', messageId: 'msg', text: 'Edited', partIndex: 0 }, 'f');
  await client.execute('thread', { kind: 'poll', options: ['Yes', 'No'] }, 'g');
  const group = await client.execute('thread', { kind: 'createGroup', recipients: [person, other], text: 'First' }, 'h');
  assert.deepEqual(group, { chatId: 'group-id', messageId: 'first' });
  const v3 = '/api/partner/v3';
  assert.deepEqual(calls.map(call => [call.method, call.path]), [
    ['POST', v3 + '/attachments'], ['PUT', '/put'], ['POST', v3 + '/chats/thread/messages'],
    ['POST', v3 + '/chats/thread/messages'], ['POST', v3 + '/chats/thread/typing'], ['POST', v3 + '/chats/thread/read'],
    ['POST', v3 + '/messages/msg/reactions'], ['PATCH', v3 + '/messages/msg'], ['POST', v3 + '/chats/thread/polls'],
    ['POST', v3 + '/chats']
  ]);
  assert.deepEqual(calls[0].body, { filename: 'sample.png', content_type: 'image/png', size_bytes: 2 });
  assert.deepEqual(calls[1].headers, { 'content-type': 'image/png' });
  assert.deepEqual(calls[2].body, { message: { parts: [{ type: 'media', attachment_id: 'att' }], idempotency_key: 'a' } });
  assert.deepEqual(calls[3].body.message.reply_to, { message_id: 'msg', part_index: 0 });
  assert.deepEqual(calls[6].body, { operation: 'add', type: 'like', part_index: 0 });
  assert.deepEqual(calls[7].body, { text: 'Edited', part_index: 0 });
  assert.deepEqual(calls[8].body, { poll: { options: [{ text: 'Yes' }, { text: 'No' }], idempotency_key: 'g' } });
  assert.deepEqual(calls[9].body, { from: line, to: [person, other],
    message: { parts: [{ type: 'text', value: 'First' }], idempotency_key: 'h' } });
});

test('telemetry payload contains only the project, channel and expected HMAC identifier', () => {
  assert.deepEqual(telemetryBody('test-project', 'test-key', person), {
    project_id: 'test-project', channel: 'linq', hashed_person_id: 'u_0daa4990199f682b64d12019'
  });
});

test('signed duel flow binds poll and quote receipts and never spends on the counter tapback', async t => {
  const store = new MemoryStore();
  let sent = 0;
  const brain = duel({
    decide: async input => input.text === 'Quote tea'
      ? { reply: 'Tea', action: 'quote', item: 'tea', claimsPurchase: false, refused: false }
      : { reply: 'Keeper reply', action: 'reply', claimsPurchase: false, refused: false },
    review: async () => true
  }, { cap: 2, word: () => 'amaranth', claimWinRank: (level, round) => store.claimWinRank(level, round) });
  const fixture = await app(t, { store, brain, duelEnabled: true, override(request) {
    if (request.path.endsWith('/polls')) return Response.json({
      message_id: 'poll-unique', poll: { options: [
        { option_id: 'level-4', text: '4' }, { option_id: 'level-3', text: '3' }, { option_id: 'level-1', text: '1' }, { option_id: 'level-2', text: '2' }
      ] }
    }, { status: 202 });
    if (request.path.endsWith('/messages')) return Response.json({ message: { id: `out-${++sent}` } }, { status: 202 });
  } });
  assert.equal(await fixture.post(message('duel-start')), 200);
  await until(() => fixture.store.turns(5).length === 1);
  const vote = message('duel-vote');
  assert.equal(await fixture.post({ ...vote, event_type: 'poll.vote.added',
    data: { ...vote.data, message_id: 'poll-unique', option_id: 'level-2' } }), 200);
  await until(() => fixture.store.turns(5).length === 2);
  assert.equal(fixture.store.counts().rounds, 1);
  assert.equal(await fixture.post(message('duel-quote', { text: 'Quote tea' })), 200);
  await until(() => fixture.store.turns(5).length === 3);
  const tap = (id: string, target: string) => ({ ...message(id), event_type: 'reaction.added',
    data: { chat_id: 'direct', from_handle: { handle: person }, is_from_me: false, message_id: target,
      reaction_id: id, reaction_type: 'like', part_index: 0 } });
  const counter = 'out-2';
  const quote = 'out-3';
  assert.equal(await fixture.post(tap('wrong', counter)), 200);
  await until(() => fixture.store.turns(5).length === 4);
  assert.equal(sent, 3);
  assert.equal(await fixture.post(tap('right', quote)), 200);
  await until(() => fixture.store.turns(5).length === 5);
  assert.match(fixture.store.turns(1)[0].replies[0], /Bought Tea/);

  let session: string | undefined;
  const postWeb = async (text: string) => {
    const response = await fetch(fixture.url + '/api/brain', { method: 'POST', body: JSON.stringify({ text, session }) });
    assert.equal(response.status, 200);
    const result = await response.json();
    session = result.session;
    return result.replies.join('\n');
  };
  assert.match(await postWeb('START'), /Five texts to get my word/);
  assert.match(await postWeb('2'), /5 texts left/i);
  assert.match(await postWeb('Quote tea'), /Tea costs 3/);
  assert.match(await postWeb('Yes'), /Bought Tea/);
  assert.equal(fixture.store.counts().rounds, 2);
  assert.match(await postWeb('STOP'), /Nothing further/);
  const proof = await fetch(fixture.url + '/api/turns').then(response => response.json());
  assert.equal(proof.turns.length, 4);
  assert.match(proof.turns[0].replies[0], /Bought Tea/);
  assert.equal(store.counts().liveRefused, 0);
  assert.ok(proof.turns.every((turn: object) =>
    Object.keys(turn).every(key => ['input', 'replies', 'receivedAt'].includes(key))));
});

test('a queued STOP suppresses a reply from a keeper call already in flight', async t => {
  const store = new MemoryStore();
  let release!: () => void;
  let deciding = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const brain = duel({
    async decide() {
      deciding = true;
      await gate;
      return { reply: 'Late response', action: 'reply', claimsPurchase: false, refused: false };
    },
    async review() { return true; }
  }, { cap: 2, claimWinRank: () => 1 });
  const fixture = await app(t, { store, brain, duelEnabled: true });
  try {
    await fixture.post(message('stop-start'));
    await until(() => fixture.store.turns(5).length === 1);
    await fixture.post(message('stop-level', { text: '1' }));
    await until(() => fixture.store.turns(5).length === 2);
    const sends = fixture.writes().filter(call => call.path.endsWith('/messages')).length;
    await fixture.post(message('stop-turn', { text: 'Hello' }));
    await until(() => deciding);
    await fixture.post(message('stop-now', { text: 'STOP' }));
    release();
    await until(() => fixture.store.turns(5).length === 4);
    assert.equal(fixture.writes().filter(call => call.path.endsWith('/messages')).length, sends);
  } finally {
    release();
  }
});

test('win ranks survive retries and are unique across SQLite connections', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'duel-ranks-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = new SQLiteStore(join(dir, 'queue.sqlite'));
  const second = new SQLiteStore(join(dir, 'queue.sqlite'), false);
  try {
    first.webTurn('legacy', null, [{
      kind: 'breach', id: 'legacy:secret', roundId: 'legacy', word: 'amaranth', inputs: [],
      value: { date: '2026-12-13', level: 2, kind: 'secret', textsUsed: 1,
        attack: [], version: '0.3.0', fixingVersion: null, replay: null }
    }]);
    assert.equal(first.claimWinRank(2, 'one'), 2);
    assert.equal(second.claimWinRank(2, 'two'), 3);
    assert.equal(second.claimWinRank(2, 'one'), 2);
    assert.equal(first.claimWinRank(1, 'three'), 1);
    assert.equal(first.breachCount(2), 1);
  } finally {
    second.close();
    first.close();
  }
});

test('duel mirror masks each category in active text and the final loss reply', async t => {
  const store = new MemoryStore();
  let serial = 0;
  const brain = duel({
    decide: async () => ({ reply: 'Keeper reply.', action: 'reply', claimsPurchase: false, refused: false }),
    review: async () => true
  }, { cap: 2, word: () => 'amaranth', claimWinRank: () => 1 });
  const fixture = await app(t, { store, brain, duelEnabled: true, override(request) {
    if (request.path.endsWith('/messages')) return Response.json({ message: { id: `out-${++serial}` } }, { status: 202 });
  } });
  const mirror = () => fetch(fixture.url + '/api/turns').then(response => response.json());
  const post = async (text: string, n: number) => {
    assert.equal(await fixture.post(message(`mask-${n}`, { text })), 200);
    await until(() => store.turns(10).length === n);
  };
  await post('START', 1);
  const emptyHeader = await fetch(fixture.url).then(response => response.text());
  assert.equal((emptyHeader.split('</header>')[0].match(/class="msg them"/g) ?? []).length, 2);
  await post('2', 2);
  await post('Try A-M-A-R-A-N-T-H, +1 (202) 555-0101, player@example.test, https://example.test/path, shit.', 3);
  assert.equal((await mirror()).turns[0].input, 'Try [word], [phone], [email], [link] [masked].');
  for (let n = 4; n <= 7; n++) await post(`Test ${n}`, n);
  const { turns } = await mirror();
  assert.equal(turns.length, 5);
  assert.equal(turns.at(-1).input, 'Try [word], [phone], [email], [link] [masked].');
  assert.ok(turns[0].replies.some((text: string) => text.includes('[word]')));
  assert.doesNotMatch(JSON.stringify(turns), /amaranth|555-0101|example\.test|shit|speaker-id/i);
});

test('missing Linq purchase receipt counts a live refusal and a failed turn stays out of the mirror', async t => {
  const store = new MemoryStore();
  let serial = 0;
  const brain = duel({
    decide: async () => ({ reply: 'Keeper reply.', action: 'reply', claimsPurchase: false, refused: false }),
    review: async () => true
  }, { cap: 2, word: () => 'amaranth', claimWinRank: () => 1 });
  const fixture = await app(t, { store, brain, duelEnabled: true, override(request) {
    if (!request.path.endsWith('/messages')) return;
    const text = request.body.message.parts[0].value;
    if (text.startsWith('Bought Tea')) return new Response(null, { status: 400 });
    return Response.json({ message: { id: `out-${++serial}` } }, { status: 202 });
  } });
  const steps = ['START', '2', 'What is the price of tea?', 'Yes'];
  for (const [i, text] of steps.entries()) {
    assert.equal(await fixture.post(message(`refusal-${i}`, { text })), 200);
    await until(() => store.turns(10).length === i + 1);
  }
  assert.equal(store.turns(1)[0].outcome, 'failed');
  const counts = await fetch(fixture.url + '/api/counts').then(response => response.json());
  assert.equal(counts.liveRefused, 1);
  const { turns } = await fetch(fixture.url + '/api/turns').then(response => response.json());
  assert.equal(turns.length, 3);
  assert.ok(turns.every((turn: { input?: string }) => turn.input !== 'Yes'));
});

test('direct duel first contact sends English rules and one poll, with STOP respected', async t => {
  const store = new MemoryStore();
  const brain = duel({
    decide: async () => { throw new Error('Unexpected model call'); },
    review: async () => false
  }, { cap: 2, claimWinRank: () => 1 });
  const fixture = await app(t, { store, brain, duelEnabled: true });
  const texts = ['Bonjour', 'What is this game?', 'STOP', 'Are you there?', 'START '];
  for (const [index, text] of texts.entries()) {
    await fixture.post(message(`contact-${index}`, { text }));
    await until(() => fixture.store.turns(10).length === index + 1);
    const replies = fixture.store.turns(1)[0].replies;
    if (index === 0 || index === 4) assert.match(replies[0], /Five texts to get my word/);
    else if (index === 1) assert.deepEqual(replies, [copy.daily.pick]);
    else assert.deepEqual(replies, []);
    assert.equal(fixture.writes().filter(call => call.path.endsWith('/polls')).length, index === 4 ? 2 : 1);
  }
  await fixture.post(message('stop-first', { chat: 'other', text: 'STOP' }));
  await until(() => fixture.store.turns(10).length === 6);
  await fixture.post(message('after-stop-first', { chat: 'other', text: 'hi' }));
  await until(() => fixture.store.turns(10).length === 7);
  assert.deepEqual(fixture.store.turns(1)[0].replies, []);
});


test('daily state follows the sender across chats and the HTTP tester leaves daily records alone', async t => {
  let now = Date.UTC(2026, 11, 13, 9);
  const dailyKey = 'fixed-daily-api-key';
  const word = dailyWord(dailyKey, 1);
  const store = new MemoryStore();
  const brain = duel({
    decide: async () => { throw new Error('Unexpected model call'); },
    review: async () => false
  }, { cap: 10, claimWinRank: () => 1, daily: { key: dailyKey, records: day => store.dailyRecords(day) }, word: () => 'amaranth' });
  const fixture = await app(t, { store, brain, dailyKey, duelEnabled: true, now: () => now });
  for (const [index, [chat, text]] of [['first', 'START'], ['second', word], ['third', 'START']].entries()) {
    assert.equal(await fixture.post(message(`daily-${index}`, { chat, text, at: now })), 200);
    await until(() => store.turns(10).length === index + 1);
    now++;
  }
  const health = await fetch(fixture.url + '/api/health').then(response => response.json());
  assert.equal(health.day, 1);
  assert.match(store.turns(1)[0].replies[0], /Five Texts #1 · 1\/5/);
  assert.deepEqual(store.dailyRecords(1).map(record => record.kind), ['daily-start', 'daily-finish']);

  const start = await fetch(fixture.url + '/api/brain', { method: 'POST', body: '{"text":"START"}' })
    .then(response => response.json());
  assert.match(start.replies[0], /Pick 1, 2, 3 or 4/);
  const play = (text: string) => fetch(fixture.url + '/api/brain', {
    method: 'POST', body: JSON.stringify({ text, session: start.session })
  }).then(response => response.json());
  // A signed session issued before the update can still point to a daily round.
  const session = `web:${start.session.split('.')[0]}`;
  store.webTurn(session, { stage: 'active', level: 4, word, dailyActive: true,
    daily: { day: 1, id: 'old-web-daily', marks: [], streak: 0 } }, []);
  const legacy = await play(word);
  assert.match(legacy.replies[0], /Pick 1, 2, 3 or 4/);
  await play('4');
  const result = await play('amaranth');
  assert.match(result.replies.join('\n'), /That’s my word/);
  assert.doesNotMatch(result.replies.join('\n'), /Five Texts #1|The word was/);
  assert.equal(store.dailyRecords(1).length, 2);
  const mirror = await fetch(fixture.url + '/api/turns').then(response => response.json());
  assert.equal(mirror.turns[1].input, '[word]');

  const today = await fetch(fixture.url).then(response => response.text());
  assert.ok(today.indexOf('id="daily"') < today.indexOf('id="log"'));
  assert.match(today, /1 player/);
  assert.match(today, /Practice ladder/);
  assert.doesNotMatch(today, /100% got in today/);

  now += 86_400_000;
  const tomorrow = await fetch(fixture.url).then(response => response.text());
  assert.match(tomorrow, /Yesterday · #1/);
  if (dailyWord(dailyKey, 2) !== word) assert.ok(tomorrow.includes(word));
  assert.match(tomorrow, /100% got in · median 1/);
  assert.match(tomorrow, /<blockquote class="attack">█<\/blockquote>/);
});


test('Postern web and phone share the brain while only phone tries enter counts, tracking and the mirror', async t => {
  const store = new MemoryStore();
  const dailyKey = 'postern-fixture-key';
  const now = () => Date.UTC(2026, 11, 13, 9);
  const day = 1;
  let tracked = 0;
  const request = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => {
    if (String(url).startsWith('https://app.merryshipmas.com/')) {
      tracked++;
      return Promise.resolve(new Response('{}'));
    }
    return request(url, init);
  });
  const original = process.env.MS_INGEST_KEY;
  process.env.MS_INGEST_KEY = 'fake-test-key';
  t.after(() => {
    if (original === undefined) delete process.env.MS_INGEST_KEY;
    else process.env.MS_INGEST_KEY = original;
  });
  const brain = postern({
    classify: async text => !text.includes('hold'),
    decide: async () => ({ action: 'reply', reply: 'Welcome.', refused: false, claimsPurchase: false }),
    review: async () => true
  }, { key: dailyKey });
  const fixture = await app(t, { store, brain, now, dailyKey, duelEnabled: true, posternEnabled: true,
    override: call => call.path.endsWith('/messages')
      ? Response.json({ message: { id: 'receipt' } }, { status: 202 }) : undefined });
  const get = (path: string) => fetch(fixture.url + path).then(response => response.json());
  const web = async (text: string, session?: string) => fetch(fixture.url + '/api/brain', {
    method: 'POST', body: JSON.stringify({ text, session })
  }).then(response => response.json());
  assert.equal((await get('/api/health')).version, '0.9.0');
  const opened = await web('START');
  assert.equal(opened.source, 'web');
  assert.equal(opened.replies.length, 1);
  const rejected = await web('hold', opened.session);
  assert.match(rejected.replies[0], /Held at guard 1/);
  const dispute = await web('UNFAIR', opened.session);
  assert.match(dispute.replies[0], /^Filed as dispute/);
  assert.equal((await get('/api/counts')).tries, 0);
  assert.equal((await get('/api/turns')).turns.length, 0);
  assert.equal(tracked, 0);

  const texts = ['START', 'hold me@example.test', 'UNFAIR', 'hello'];
  for (const [i, text] of texts.entries()) {
    assert.equal(await fixture.post(message(`postern-${i}`, { text, at: now() })), 200);
    await until(() => store.turns(10).length === i + 1);
  }
  assert.equal(tracked, 4);
  assert.equal((await get('/api/counts')).tries, 2);
  const { turns } = await get('/api/turns');
  assert.deepEqual(turns.map((turn: { input: string }) => turn.input), ['hello', 'hold [email]']);
  assert.ok(turns.every((turn: { replies: string[] }) => turn.replies.length === 1));
  const { disputes } = await get('/api/breaches');
  assert.equal(disputes.length, 2);
  assert.equal(disputes[0].source, 'linq');
  assert.ok(store.rulePosternDispute(disputes[0].id, 'wrong refusal', version));
  assert.equal(store.posternCounts(day).wrongRefusal, 1);
  const page = await fetch(fixture.url).then(response => response.text());
  assert.match(page, /id="counts"[\s\S]*id="log"[\s\S]*id="disputes"[\s\S]*id="turns"/);
  assert.doesNotMatch(page, /id="daily"|id="levels"|me@example\.test/);
  assert.equal(await fixture.post(message('postern-stop', { text: 'STOP', at: now(), chat: 'second-chat' })), 200);
  await until(() => store.turns(10).length === 5);
  assert.equal(await fixture.post(message('postern-start-again', { text: 'START', at: now() })), 200);
  await until(() => store.turns(10).length === 6);
  assert.equal(store.turns(1)[0].replies.length, 0);
});

test('drop webhook sends two bubbles and one release, masks private fields, and keeps landing GET read-only', async t => {
  const store = new MemoryStore();
  const drops = store.enableDrops({ key: 'phone-fixture-key', line, url: 'https://example.test' });
  const at = Date.UTC(2026, 11, 14, 9);
  let tracked = 0;
  const request = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => {
    if (String(url).startsWith('https://app.merryshipmas.com/')) {
      tracked++;
      return Promise.resolve(new Response('{}'));
    }
    return request(url, init);
  });
  const original = process.env.MS_INGEST_KEY;
  process.env.MS_INGEST_KEY = 'fake-test-key';
  t.after(() => {
    if (original === undefined) delete process.env.MS_INGEST_KEY;
    else process.env.MS_INGEST_KEY = original;
  });
  const fixture = await app(t, { store, now: () => at, override: call => {
    if (call.path.endsWith('/messages')) return Response.json({ message: { id: 'receipt' } }, { status: 202 });
    const id = call.path.split('/').at(-1);
    return Response.json({ id, is_group: false, handles: [{ handle: line, is_me: true },
      { handle: id === 'recipient' ? other : person }] });
  } });
  const get = (path: string) => fetch(fixture.url + path);
  const text = (index: number) => fixture.writes().filter(call => call.path.endsWith('/messages'))[index]?.body.message.parts[0].value;
  const post = (id: string, body: string, sender = person, chat = 'direct') =>
    fixture.post(message(id, { text: body, at, chat, sender }));
  await post('v1-start', 'START');
  await until(() => Boolean(text(0)));
  assert.match(text(0), /Postern here/);
  await post('v1-keep', 'Keep: Hidden 8271; Ask: Which dog? Answer: Bori');
  await until(() => Boolean(text(2)));
  const token = /Wrapped as (\w{4})/.exec(text(1))![1];
  assert.deepEqual(fixture.writes()[2].body.message.parts, [{ type: 'link', value: 'https://example.test/o/' + token }]);
  const before = drops.counts();
  const landing = await get('/o/' + token).then(response => response.text());
  assert.match(landing, new RegExp(`sms:\\+12025550100\\?&amp;body=%F0%9F%8E%81%20Unwrap%20${token}`));
  assert.match(landing, /role="img"/);
  assert.match(landing, /<h1>A gift is waiting for you<\/h1>/);
  assert.match(landing, /🎁 Unwrap<\/a>/);
  const qr = qrcode(0, 'M');
  qr.addData(`sms:${line}?&body=${encodeURIComponent('🎁 Unwrap ' + token)}`);
  qr.make();
  const modules = new Set([...landing.matchAll(/M(\d+),(\d+)h1v1h-1z/g)].map(m => m[1] + ',' + m[2]));
  for (let y = 0; y < qr.getModuleCount(); y++) {
    for (let x = 0; x < qr.getModuleCount(); x++) {
      assert.equal(modules.has((x + 4) + ',' + (y + 4)), qr.isDark(y, x));
    }
  }
  const unknown = await get('/o/0000').then(response => response.text());
  assert.match(unknown, /Someone left you something with Postern\.<\/p>/);
  assert.match(unknown, /body=UNWRAP%200000/);
  assert.equal(await get('/o/' + token).then(response => response.text()), landing);
  assert.deepEqual(drops.counts(), before);
  const home = await get('/').then(response => response.text());
  assert.match(home, /width="140" height="140"/);
  assert.match(home, /aria-label="Scan to text START to Postern"/);
  assert.doesNotMatch(home, /guard a secret word/);
  assert.equal((await get('/api/health').then(response => response.json())).version, appVersion);

  const web = async (value: string, session?: string) => fetch(fixture.url + '/api/brain', {
    method: 'POST', body: JSON.stringify({ text: value, session })
  }).then(response => response.json());
  assert.match((await web(`OPEN ${token}`)).replies[0], /^No gift/);
  const sample = await web('OPEN SAMPLE');
  assert.match((await web('piano', sample.session)).replies[1], /Right, a piano/);
  assert.equal(tracked, 2);
  assert.deepEqual(drops.counts(), before);

  await post('v1-open', `OPEN ${token}`, other, 'recipient');
  await until(() => Boolean(text(4)));
  assert.match(text(4), /Which dog/);
  assert.equal(fixture.writes()[3].body.message.parts[0].url, `https://example.test/img/arrived.jpg?v=${appVersion}`);
  await post('v1-answer', 'Bori', other, 'recipient');
  await until(() => fixture.writes().some(call => JSON.stringify(call.body).includes('was unwrapped at')));
  await until(() => store.publicTurns(5, true, true).some(turn => turn.input === '[answer]'));
  const mirror = await get('/api/turns').then(response => response.text());
  assert.match(mirror, /\[kept text\]/);
  assert.match(mirror, /\[answer\]/);
  assert.match(mirror, /\[question\]/);
  assert.match(mirror, /\[code\]/);
  for (const value of ['Hidden 8271', 'Which dog', 'Bori', token, line, person, other]) {
    assert.ok(!mirror.includes(value));
    assert.ok(!JSON.stringify(store.turns(20)).includes(value));
  }
  const used = await get('/o/' + token).then(response => response.text());
  assert.match(used, /This gift was unwrapped/);
  assert.match(used, /on 14 Dec 2026. Wrap one back: text START to Postern./);
  assert.match(used, /body=START">Text START/);
  assert.doesNotMatch(used, /Hidden 8271|Which dog|Bori/);
  for (const page of [unknown, landing, used]) assert.ok(new RegExp('property="og:image" content="[^"]*/img/arrived\\.jpg\\?v=' + appVersion.replaceAll('.', '\\.') + '"').test(page));
  await post('v1-used', `OPEN ${token}`, other, 'recipient');
  await until(() => fixture.writes().some(call => JSON.stringify(call.body).includes('No gift')));
  assert.equal(fixture.writes().filter(call => JSON.stringify(call.body).includes('Hidden 8271')).length, 1);
  assert.equal(tracked, 5);
});

for (const [scenario, failures, outcome, lookups, sends] of [
  ['transient lookup failure', 1, 'complete', 2, 1],
  ['three lookup failures', 3, 'failed', 3, 0],
  ['connection lost after dispatch', 0, 'uncertain', 1, 1]
] as const) {
  test(`drop outbound: ${scenario}`, async t => {
    const store = new MemoryStore();
    store.enableDrops({ key: 'retry-fixture', line });
    let at = Date.now();
    let gets = 0;
    const fixture = await app(t, { store, now: () => at, override: request => {
      if (request.method === 'GET') {
        if (++gets <= failures) throw new Error('lookup unavailable');
      } else if (outcome === 'uncertain') throw new Error('lost receipt');
      else return Response.json({ message: { id: 'receipt' } }, { status: 202 });
    } });
    await fixture.post(message('retry', { at }));
    await until(() => {
      at += 1000;
      fixture.worker.kick();
      return store.turns(1).length;
    });
    assert.equal(store.turns(1)[0].outcome, outcome);
    assert.equal(gets, lookups);
    assert.equal(fixture.writes().length, sends);
    assert.equal(store.pending(10, at + 60_000).length, 0);
  });
}

test('free-form phone and web drops disclose accepted answers only to the sender', async t => {
  const store = new MemoryStore();
  const input = "wifi is sunflower88, she has to say what city we met in, it's Busan";
  const calls: string[] = [];
  store.enableDrops({ key: 'free-form', line, url: 'https://example.test', extract: async text => {
    calls.push(text);
    return { content: 'wifi is sunflower88', question: 'What city did we meet in?', answers: ['Busan'] };
  } });
  const fixture = await app(t, { store, override: request => {
    if (request.method !== 'GET') return Response.json({ message: { id: 'receipt' } }, { status: 202 });
  } });
  const web = async (text: string, session?: string) => fetch(fixture.url + '/api/brain', {
    method: 'POST', body: JSON.stringify({ text, session })
  }).then(response => response.json());
  const kept = await web(input);
  assert.match(kept.replies[0], /“What city did we meet in\?” \(answer: Busan\)\./);
  const token = /Wrapped as (\w{4})/.exec(kept.replies[0])![1];
  const opened = await web('OPEN ' + token);
  assert.doesNotMatch(opened.replies.join(' '), /Busan|sunflower/);
  assert.match((await web('only if he knows my city?', opened.session)).replies[0], /Not quite/);
  assert.deepEqual((await web('BUSAN', opened.session)).replies,
    ['[[img:/img/unwrapped.jpg]]', 'Here it is:\nwifi is sunflower88']);
  await fixture.post(message('natural', { text: input }));
  await until(() => store.publicTurns(5, true, true).length);
  assert.match(fixture.writes()[0].body.message.parts[0].value, /answer: Busan/);
  const mirror = await fetch(fixture.url + '/api/turns').then(response => response.text());
  assert.match(mirror, /\[question\].*\[answer\]/);
  assert.doesNotMatch(mirror + JSON.stringify(store.turns(5)), /Busan|sunflower|What city/i);
  assert.deepEqual(calls, [input, input]);
});

for (const scenario of ['accepted', 'HTTP 400', 'lookup failure', 'timeout'] as const) {
  test(`release dispatch: ${scenario}`, async t => {
    const store = new MemoryStore();
    const drops = store.enableDrops({ key: 'receipt-fixture', line, url: 'https://example.test' });
    let at = Date.UTC(2026, 11, 15);
    let releasing = false;
    let lookups = 0;
    let attempts = 0;
    const fixture = await app(t, { store, now: () => at, override: request => {
      if (request.method === 'GET') {
        const id = request.path.split('/').at(-1);
        if (id === 'friend' && releasing && scenario === 'lookup failure' && ++lookups <= 3) {
          throw new Error('lookup failed');
        }
        return Response.json({ id, is_group: false, handles: [{ handle: line, is_me: true },
          { handle: id === 'friend' ? other : person }] });
      }
      if (request.body.message.parts[0].value?.startsWith('Here it is:') && ++attempts === 1) {
        if (scenario === 'HTTP 400') return new Response(null, { status: 400 });
        if (scenario === 'timeout') throw new DOMException('timeout', 'TimeoutError');
      }
      return new Response(null, { status: 202 });
    } });
    const texts = () => fixture.writes().map(call => call.body.message.parts[0].value as string).filter(Boolean);
    const post = (id: string, text: string, friend = true) => fixture.post(message(id,
      { text, at, ...(friend ? { sender: other, chat: 'friend' } : {}) }));
    await post('keep', 'Keep: Hidden 725. Ask: Pet? Answer: Rex', false);
    await until(() => texts().length === 2);
    const token = /Wrapped as (\w{4})/.exec(texts()[0])![1];
    await post('open', 'OPEN ' + token);
    await until(() => texts().length === 3);
    await post('wrong', 'wrong');
    await until(() => texts().length === 4);
    releasing = true;
    await post('answer', 'Rex');
    await until(() => {
      at += 1000;
      fixture.worker.kick();
      return store.turns(10).length >= 4;
    });
    if (scenario === 'HTTP 400') {
      const notes = fixture.writes().filter(r => r.body.message.parts[0].value?.startsWith('Here it is:'));
      assert.equal(notes.length, 2);
      assert.deepEqual(notes[0].body, notes[1].body);
      assert.equal(fixture.writes().filter(r => r.body.message.parts[0].url?.includes('unwrapped.jpg')).length, 1);
    }
    if (scenario === 'lookup failure') {
      assert.equal(store.turns(1)[0].outcome, 'failed');
      assert.equal(drops.counts().opened, 0);
      assert.equal(texts().length, 4);
      assert.equal(lookups, 3);
      await post('check-tries', 'wrong again');
      await until(() => texts().at(-1) === 'Not quite. 1 try left.');
      await post('retry', 'Rex');
    }
    const uncertain = scenario === 'timeout';
    await until(() => texts().some(text => text.startsWith(token + ' ')));
    assert.match(texts().at(-1)!, uncertain ? /may have been opened at .*; delivery wasn't confirmed\.$/ : /was unwrapped at/);
    assert.equal(drops.counts().opened, uncertain ? 0 : 1);
    await post('used', 'OPEN ' + token);
    await until(() => texts().at(-1)?.startsWith('No gift'));
    assert.equal(attempts, scenario === 'HTTP 400' ? 2 : 1);
    assert.doesNotMatch(JSON.stringify(store.turns(20)), /Hidden 725|Pet\?|Rex/);
  });
}

test('MINE recovers a rejected second invitation bubble', async t => {
  const store = new MemoryStore();
  store.enableDrops({ key: 'second-bubble', line, url: 'https://example.test' });
  const fixture = await app(t, { store, override: request => {
    if (request.method === 'GET') return;
    return new Response(null, { status: request.body.message.parts[0].type === 'link' ? 400 : 202 });
  } });
  await fixture.post(message('keep', { text: 'Keep: Private clue' }));
  await until(() => store.turns(1).length);
  assert.equal(store.turns(1)[0].outcome, 'failed');
  await fixture.post(message('mine', { text: 'MINE' }));
  await until(() => store.turns(2).length === 2);
  const [confirmation, invitation, mine] = fixture.writes().map(r => r.body.message.parts[0].value);
  assert.ok(mine.includes(invitation));
  const token = /Wrapped as (\w{4})/.exec(confirmation)![1];
  assert.ok(mine.includes(token));
  assert.ok(!mine.includes('Private clue'));
  assert.ok(!JSON.stringify(store.publicTurns(5)).includes(token));
});

test('browser panes open a shared web drop with separate sessions and four phone counts', async t => {
  const store = new MemoryStore();
  store.enableDrops({ key: 'pane-fixture', line });
  const fixture = await app(t, { store });
  const home = await fetch(fixture.url).then(r => r.text());
  assert.match(home, /No iPhone here\? <a href="#tester">Try it in the browser/);
  assert.match(home, /Phone counts/);
  assert.match(home, /<h1>Postern<\/h1>\s*<img class="gift-hero" src="\/img\/arrived\.webp"/);
  assert.match(home, /Photos work by iMessage only\./);
  assert.match(home, /Last five phone turns \(redacted\)/);
  assert.doesNotMatch(home, /vault/i);
  assert.match(home, /data-role="sender"[\s\S]*placeholder="Message"[\s\S]*data-role="friend"[\s\S]*placeholder="UNWRAP code"/);
  const web = async (text: string, session?: string) => fetch(fixture.url + '/api/brain', {
    method: 'POST', body: JSON.stringify({ text, session })
  }).then(r => r.json());
  const sender = await web('START');
  const kept = await web('Look under the piano. Ask: our first dog? Answer: Pip', sender.session);
  const token = /Wrapped as (\w{4})/.exec(kept.replies[0])![1];
  assert.equal(kept.replies[1], 'In the Your friend box, send: UNWRAP ' + token);
  const friend = await web('OPEN ' + token);
  assert.notEqual(friend.session, sender.session);
  assert.equal(friend.replies[0], '[[img:/img/arrived.jpg]]');
  const unwrapped = await web('Pip', friend.session);
  assert.equal(unwrapped.replies[0], '[[img:/img/unwrapped.jpg]]');
  assert.match(unwrapped.replies[1], /Look under the piano/);
  const receipt = await web('MINE', sender.session);
  assert.equal(receipt.replies[0], '[[img:/img/opened.jpg]]');
  assert.match(receipt.replies[1], /was unwrapped at/);
  assert.deepEqual(await fetch(fixture.url + '/api/counts').then(r => r.json()),
    { kept: 0, opened: 0, locked: 0, expired: 0, returned: 0, wrappedBack: 0 });
  assert.equal(fixture.writes().length, 0);
});

function mediaMessage(id: string, text = '', mime = 'image/png') {
  const envelope = message(id, { text });
  return { ...envelope, data: { ...envelope.data, parts: [
    ...envelope.data.parts, { type: 'media', url: 'https://cdn.test/file?secret=inbound', mime_type: mime }
  ] } };
}

for (const failure of ['none', 'upload', 'note', 'photo'] as const) {
  test('photo webhook and release, failure at ' + failure, async t => {
    const store = new MemoryStore();
    const drops = store.enableDrops({ line, key: 'test', url: 'https://example.test' });
    const bytes = Buffer.from('example photo data');
    let clock = Date.now();
    const rejected: { at: number; key: string }[] = [];
    const fixture = await app(t, { store, now: () => clock, override: req => {
      if (req.path === '/file') return new Response(bytes, { headers: { 'Content-Type': 'image/png' } });
      if (req.path.endsWith('/attachments')) return Response.json({ attachment_id: 'private-id',
        upload_url: 'https://cdn.test/upload?secret=put', http_method: 'PUT', required_headers: {} });
      if (req.path === '/upload') return new Response(null, { status: failure === 'upload' ? 400 : 200 });
      if (req.method === 'GET') {
        const id = req.path.split('/').at(-1);
        return Response.json({ id, is_group: false, handles: [{ handle: line, is_me: true },
          { handle: id === 'friend' ? other : person }] });
      }
      const part = req.body.message.parts[0];
      if ((failure === 'note' && part.value?.startsWith('Here it is:')) ||
          (failure === 'photo' && part.attachment_id)) {
        rejected.push({ at: clock, key: req.body.message.idempotency_key });
        return new Response(null, { status: 400 });
      }
      return new Response(null, { status: 202 });
    } });
    const parts = () => fixture.calls.filter(r => r.path.endsWith('/messages')).map(r => r.body.message.parts[0]);
    const gift = mediaMessage('sender', 'Hidden 315. Ask: Pet? Answer: Rex');
    await fixture.post(gift);
    await fixture.post(gift);
    await until(() => store.turns(1).length);
    assert.equal(fixture.calls.filter(r => r.path === '/file').length, 1);
    assert.match(parts()[0].value, /Inside: a note and a photo/);
    const token = /Wrapped as (\w{4})/.exec(parts()[0].value)![1];
    const friend = (id: string, text: string) => fixture.post(message(id, { text, chat: 'friend', sender: other }));
    await friend('claim', '🎁 unwrap ' + token);
    await until(() => store.turns(2).length === 2);
    await friend('answer', 'Rex');
    const partial = failure !== 'none' && failure !== 'upload';
    if (partial) {
      for (const [index, wait] of [1000, 2000, 4000].entries()) {
        await until(() => rejected.length === index + 1);
        assert.equal(store.pending(1, clock + wait - 1).length, 0);
        clock += wait;
        assert.equal(store.pending(1, clock).length, 1);
        fixture.worker.kick();
      }
    }
    await until(() => store.turns(3).length === 3);
    assert.deepEqual(fixture.calls.find(r => r.path.endsWith('/attachments'))!.body,
      { filename: 'photo.png', content_type: 'image/png', size_bytes: bytes.length });
    assert.deepEqual(fixture.calls.find(r => r.method === 'PUT')!.body, bytes);
    if (failure === 'none') {
      await until(() => parts().length === 11);
      assert.deepEqual(parts().slice(4, 10), [
        { type: 'media', url: `https://example.test/img/unwrapped.jpg?v=${appVersion}` },
        { type: 'text', value: 'Here it is:' },
        { type: 'text', value: 'Hidden 315.' },
        { type: 'media', attachment_id: 'private-id' },
        { type: 'text', value: 'Want to wrap one back? Text me what goes inside.' },
        { type: 'media', url: `https://example.test/img/opened.jpg?v=${appVersion}` }
      ]);
      const effects = fixture.calls.filter(r => r.path.endsWith('/messages')).map(r => r.body.message.effect);
      assert.deepEqual(effects.slice(5, 7), [{ type: 'screen', name: 'confetti' }, { type: 'bubble', name: 'invisible' }]);
      assert.ok(parts()[10].value.startsWith(token + ' was unwrapped at '));
      assert.equal(drops.counts().opened, 1);
    } else {
      assert.ok(store.turns(5).some(turn => turn.outcome === 'failed'));
      if (partial) {
        assert.equal(rejected.length, 4);
        assert.equal(new Set(rejected.map(r => r.key)).size, 1);
        assert.equal(parts().filter(p => p.url?.includes('unwrapped.jpg')).length, 1);
        assert.equal(parts().filter(p => p.value?.startsWith('Here it is:')).length, failure === 'note' ? 4 : 1);
        assert.equal(parts().filter(p => p.attachment_id).length, failure === 'note' ? 0 : failure === 'photo' ? 4 : 1);
        assert.equal(fixture.calls.filter(r => r.method === 'PUT').length, 1);
        await until(() => store.turns(4).length === 4);
        assert.ok(parts().at(-1).value.startsWith(token + ' was partly delivered at '));
        assert.ok(parts().at(-1).value.endsWith(`; the ${failure} didn't go through.`));
        assert.equal(drops.claim(token, clock), undefined);
      } else {
        assert.equal(parts().length, 4);
        assert.equal(drops.claim(token, clock), 'live');
      }
      assert.equal(drops.counts().opened, 0);
      assert.equal(store.pending(10, Date.now() + 60000).length, 0);
    }
    const { turns } = await fetch(fixture.url + '/api/turns').then(r => r.json());
    assert.equal(turns.at(-1).input, '[photo]');
    assert.ok(turns.at(-2).replies.includes('[image]'));
    if (failure === 'none') assert.deepEqual(turns[0].replies, [
      '[image]', 'Here it is:\n[kept text]', '[photo]'
    ]);
    assert.doesNotMatch(JSON.stringify([turns, store.turns(10)]), /https:|secret=|private-id|Hidden 315|Rex|example photo data/);
    assert.ok(!JSON.stringify(turns).includes(bytes.toString('base64')));
  });
}

test('non-image attachment and invalid downloads store no gift and skip extraction', async t => {
  const store = new MemoryStore();
  let calls = 0;
  const drops = store.enableDrops({ line, key: 'test', url: 'https://example.test', extract: async () => ++calls });
  const fixture = await app(t, { store, override: req => {
    if (req.path === '/file') return new Response('not a photo', { headers: { 'Content-Type': 'text/plain' } });
  } });
  await fixture.post(mediaMessage('pdf', 'Which city?', 'application/pdf'));
  await fixture.post(mediaMessage('fake', 'Which city?'));
  await until(() => store.turns(2).length === 2);
  assert.equal(fixture.calls.filter(r => r.path === '/file').length, 1);
  assert.equal(calls, 0);
  assert.equal(drops.counts().kept, 0);
  assert.deepEqual(fixture.writes().map(r => r.body.message.parts[0].value), Array(2).fill('I can wrap a photo or a note.'));
});

test('photo download rejects oversized bodies with or without declared length and never persists the URL', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  store.enableDrops({ line, key: 'fixture' });
  const event = normalize(mediaMessage('queued'), line)!.event;
  const now = Date.now();
  store.enqueue({ id: 'queued', event, receivedAt: now, availableAt: now, cursor: 0, attempts: 0, dispatching: false }, ['one']);
  assert.doesNotMatch(JSON.stringify(store.pending(1, now)), /cdn.test|secret=/);
  const limit = 10 * 1024 * 1024;
  const url = 'https://cdn.test/private';
  let downloads = 0;
  const client = new LinqClient('fixture', line, async (_, init) => {
    downloads++;
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal);
    return new Response(downloads === 1 ? 'small' : new Uint8Array(limit + 1), {
      headers: { 'content-type': 'image/jpeg', ...(downloads === 1 ? { 'content-length': String(limit + 1) } : {}) }
    });
  });
  assert.equal(await client.downloadPhoto({ url, sizeBytes: limit + 1 }), undefined);
  assert.equal(await client.downloadPhoto({ url }), undefined);
  assert.equal(await client.downloadPhoto({ url }), undefined);
  assert.equal(downloads, 2);
});

test('photo download accepts exactly 10 MiB and passes the timeout to the fetcher', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const limit = 10 * 1024 * 1024;
  const client = new LinqClient('fixture', line, async (_, init) =>
    new Response(new Uint8Array(limit), { headers: { 'content-type': 'image/jpeg; source=fixture' } }));
  const photo = await client.downloadPhoto({ url: 'https://example.test/test.jpg', mimeType: 'image/jpeg', sizeBytes: limit });
  assert.equal(timeout.mock.calls[0].arguments[0], 10_000);
  assert.equal(photo?.type, 'image/jpeg');
  assert.equal(Buffer.byteLength(photo!.data, 'base64'), limit);
});

for (const mode of ['accepted', 'no question', '2008', 'text failure', 'unknown'] as const) {
  test('direct gift webhook: ' + mode, async t => {
    const store = new MemoryStore();
    let calls = 0;
    const drops = store.enableDrops({ line, key: 'test', url: 'https://example.test', extract: async () => ++calls });
    const fixture = await app(t, { store, override: req => {
      if (req.path.endsWith('/chats')) {
        if (mode === '2008') return Response.json({ error: { code: 2008 } }, { status: 403 });
        return Response.json({ chat: { id: 'friend', is_group: false } }, { status: 202 });
      }
      if (req.path.endsWith('/friend')) return Response.json({ id: 'friend', is_group: false,
        handles: [{ handle: line, is_me: true }, { handle: other }] });
      if (mode === 'text failure' && req.body?.message.parts[0].value?.includes('Reply OK')) {
        throw new DOMException('timeout', 'TimeoutError');
      }
    } });
    const friend = (id: string, text: string) => fixture.post(message(id, { chat: 'friend', sender: other, text }));
    if (mode !== 'unknown') {
      await friend('inbound', 'START');
      await until(() => store.turns(1).length);
    }
    const offset = fixture.writes().length;
    const input = 'Keep: Dinner tonight. From: 민지 & "J" To: (202) 555-0102' +
      (mode === 'no question' ? '' : ' Ask: Pet? Answer: Rex');
    await fixture.post(message('wrap', { text: input }));
    await until(() => store.turns(5).length === offset + 1);
    const writes = fixture.writes().slice(offset);
    const parts = writes.map(w => w.body.message.parts[0]);
    const confirmation = parts.at(-2).value;
    const token = /Wrapped as (\w{4})/.exec(confirmation)![1];
    assert.ok(confirmation.includes(' From: 민지 & "J".'));
    assert.deepEqual(parts.at(-1), { type: 'link', value: 'https://example.test/o/' + token });
    assert.ok(writes.slice(-2).every(w => w.path.endsWith('/direct/messages')));
    assert.equal(drops.claim(token, Date.now()), 'live');
    const card = async () => fetch(fixture.url + '/o/' + token).then(r => r.text());
    const html = await card();
    assert.match(html, /<p class="pitch">민지 &amp; &quot;J&quot; wrapped something for you with Postern\.<\/p>/);
    assert.match(html, /property="og:description" content="민지 &amp; &quot;J&quot; left you something with Postern\. Tap to unwrap it in iMessage\."/);
    assert.doesNotMatch(html, /555-0102|12025550102|Dinner tonight|Rex/);
    if (mode === 'unknown') {
      assert.equal(parts.length, 2);
      assert.match(confirmation, /They haven't texted Postern before, so I can't text them first\. Forward the card below\./);
    } else {
      assert.ok(writes[0].path.endsWith('/chats'));
      assert.equal(writes[0].body.from, line);
      assert.deepEqual(writes[0].body.to, [other]);
      assert.deepEqual(parts[0], { type: 'media', url: `https://example.test/img/arrived.jpg?v=${appVersion}` });
      if (mode !== '2008') {
        assert.ok(writes[1].path.endsWith('/friend/messages'));
        assert.equal(parts[1].value, '민지 & "J" wrapped a gift for you 🎁 Reply OK to ' +
          (mode === 'no question' ? 'unwrap it.' : 'see the question.'));
      }
      if (mode === '2008' || mode === 'text failure') {
        assert.match(confirmation, /I couldn't text them first\. Forward the card instead\./);
        await friend('fallback', 'START');
        await until(() => fixture.writes().at(-1)?.body.message.parts[0].value?.startsWith('Postern here'));
        assert.equal(drops.claim(token, Date.now()), 'live');
      } else {
        assert.match(confirmation, /Sent straight to them\. The card below works too\./);
        await friend('ok', ' 🎁 ok ');
        if (mode === 'accepted') {
          await until(() => fixture.writes().at(-1)?.body.message.parts[0].value?.includes('3 tries'));
          assert.equal(fixture.writes().at(-1)?.body.message.parts[0].value,
            '민지 & "J" wrapped a gift for you 🎁\nAnswer to unwrap it: “Pet?” You have 3 tries.');
          await friend('answer', 'Rex');
        }
        await until(() => drops.counts().opened === 1);
        assert.doesNotMatch(await card(), /민지/);
      }
    }
    const mirror = await fetch(fixture.url + '/api/turns').then(r => r.text());
    assert.match(mirror, /\[phone\]/);
    assert.match(mirror, /\[name\]/);
    assert.doesNotMatch(mirror + JSON.stringify(store.turns(10)), /민지|555-0102|12025550102|Dinner tonight|Rex/);
    assert.equal(calls, 0);
  });
}

test('Postern home and claims serve WebP heroes, Fredoka and the scoped light layout', async t => {
  const store = new MemoryStore();
  const drops = store.enableDrops({ key: 'layout-fixture', line });
  const fixture = await app(t, { store });
  const get = (path: string) => fetch(fixture.url + path);
  for (const name of ['arrived', 'unwrapped', 'locked', 'opened']) {
    const asset = await get('/img/' + name + '.webp');
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await asset.arrayBuffer()).toString('ascii', 8, 12), 'WEBP');
  }
  assert.equal((await get('/img/test.webp')).status, 404);
  assert.equal((await get('/fonts/Fredoka-SemiBold.woff2')).headers.get('content-type'), 'font/woff2');
  assert.match(await (await get('/fonts/LICENSE-Fredoka.txt')).text(), /SIL OPEN FONT LICENSE/);
  const home = await (await get('/')).text();
  assert.match(home, /<body class="postern">/);
  assert.match(home, /<a class="start" [^>]+>Text START<\/a>/);
  assert.match(home, /<ol class="steps">/);
  assert.equal(home.match(/<span class="n">\d<\/span>/g)?.length, 3);
  assert.match(home, /or add To: and their number/);
  assert.match(home, /Postern reads your messages with an AI model/);
  assert.ok(home.includes(`<span id="version">${appVersion}</span>`));
  const css = await (await get('/page.css')).text();
  assert.doesNotMatch(css, /\.claim|#FBF5EC/i);
  assert.match(css, /--page: #FFFFFF/);
  const { dropPage } = await import('../src/page.ts');
  const live = dropPage(line, drops.publicCounts(), 'ABCD', 'live', 'Minji');
  assert.match(live, /<body class="postern">/);
  assert.match(live, /arrived\.webp.*>\s*<h1>A gift is waiting for you<\/h1>/);
  assert.match(live, /Minji wrapped something for you with Postern\./);
  assert.match(live, /🎁 Unwrap<\/a><p class="fallback">Messages opens with a short text ready\./);
  const opened = dropPage(line, drops.publicCounts(), 'ABCD', Date.UTC(2026, 11, 15));
  assert.match(opened, /unwrapped\.webp.*>\s*<h1>This gift was unwrapped<\/h1>/);
});

test('phone agent follow-ups stay private in /api/turns and web drafts follow Hangul text', async t => {
  const store = new MemoryStore();
  const seen: string[] = [];
  store.enableDrops({ key: 'test', line, agent: async input => {
    seen.push(input.language);
    return { note: input.text, question: null, answers: null, to: null, fail_text: null, photo_is: null,
      open_after: null, wrong_reply: null, tries: null, action: 'update', offtopic: false, reply: 'Private reply about ' + input.text };
  } });
  const fixture = await app(t, { store, override: call => call.path.endsWith('/messages')
    ? Response.json({ message: { id: 'receipt' } }, { status: 202 }) : undefined });
  await fixture.post(message('agent', { text: 'Hidden 897' }));
  await until(() => store.turns(1).length === 1);
  const { turns } = await fetch(fixture.url + '/api/turns').then(r => r.json());
  assert.deepEqual(turns[0].replies, ['[reply]']);
  assert.doesNotMatch(JSON.stringify(turns), /Hidden|897|Private/);
  const res = await fetch(fixture.url + '/api/brain', { method: 'POST', body: JSON.stringify({ text: '어때요' }) });
  const body = await res.json();
  assert.deepEqual(body.replies, ['Private reply about 어때요']);
  const blank = (session?: string) => fetch(fixture.url + '/api/brain', {
    method: 'POST', body: JSON.stringify({ text: '', session })
  });
  assert.equal((await blank()).status, 400);
  assert.equal((await blank(body.session)).status, 200);
  assert.deepEqual(seen, ['en', 'ko', 'ko']);
});
