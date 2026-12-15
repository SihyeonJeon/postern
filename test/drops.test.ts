import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore, SQLiteStore } from '../src/store.ts';
import { greeting } from '../src/drops.ts';
import type { Event } from '../src/types.ts';

const line = '+12025550100';
const now = Date.UTC(2026, 11, 14, 0);
const week = 7 * 86_400_000;
const config = { line, key: 'local-fixture', url: 'https://example.test' };
const alice = '+12025550101';
const bob = '+12025550102';
const carol = '+12025550103';
let serial = 0;

function event(text: string, who: string, at: number, options: { attachments?: boolean; group?: boolean } = {}): Event {
  const id = String(++serial);
  return {
    kind: 'message', source: 'linq', eventId: id, messageId: id, speaker: { handle: who },
    chat: { id: who, group: options.group ?? false }, occurredAt: at, late: false, text, mentioned: false,
    attachments: options.attachments ? [{ url: 'https://example.test/file' }] : []
  };
}

function fixture(store = new MemoryStore(), lineEnd?: number) {
  const drops = store.enableDrops({ ...config, lineEnd });
  const step = (text: string, who = alice, at = now, options?: Parameters<typeof event>[3]) =>
    store.dropTransaction(() => {
      drops.sweep(at);
      return drops.run(event(text, who, at, options), at);
    });
  const send = (...args: Parameters<typeof step>) => step(...args).replies.map(reply => reply.text);
  const keep = (text: string) => code(send(text)[0]);
  return { step, send, keep, store, drops };
}
const code = (message: string) => /Kept as ([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4})\./.exec(message)![1];

test('START and one follow-up produce two bubbles, and a bare lowercase code burns the drop', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  assert.deepEqual(send('start'), [greeting]);
  const kept = send('The gift is under the stairs');
  const token = code(kept[0]);
  assert.equal(kept.length, 2);
  assert.equal(kept[1], `I left something for you with Postern. Text OPEN ${token} to ${line}, or tap https://example.test/o/${token}`);
  assert.deepEqual(send(token.toLowerCase(), bob), [
    'Here it is:\nThe gift is under the stairs\n\nThat was the only copy; it is deleted now.'
  ]);
  assert.match(send(`OPEN ${token}`, carol)[0], /^No drop/);
  assert.equal(drops.counts().opened, 1);
  assert.match((store.pending(20, now)[0].plan![0] as { text: string }).text, /was opened/);
});

test('question, exact Unicode comparison, length checks, global lock and owner-only unlock', t => {
  const { store, step, send, keep, drops } = fixture();
  t.after(() => store.close());
  const token = keep('Keep: gate code 4471. Ask: what was our first dog called? Answer: Bori / Straße');
  assert.match(send(`MINE`)[0], /first dog called/);
  assert.doesNotMatch(send('MINE')[0], /4471|Straße/);
  assert.match(send(`open ${token.toLowerCase()}`, bob)[0], /first dog called.*3 tries/);
  assert.deepEqual(send('x'.repeat(61), bob), ['Just the answer, please. 3 tries left.']);
  assert.deepEqual(send('a\nb', bob), ['Just the answer, please. 3 tries left.']);
  assert.deepEqual(send('wrong', bob), ['Not it. 2 tries left.']);
  assert.deepEqual(send('Bori please', bob), ['Not it. 1 tries left.']);
  assert.deepEqual(send('wrong again', bob), ['Locked. Only the sender can unlock it.']);
  assert.match(send(`OPEN ${token}`, carol)[0], /^Locked/);
  assert.match(send(`UNLOCK ${token}`, carol)[0], /^No drop/);
  assert.match(send(`UNLOCK ${token}`)[0], /unlocked/);
  assert.match(send(`OPEN ${token}`, carol)[0], /3 tries/);
  const opened = step('  ＳＴＲＡＳＳＥ！  ', carol);
  assert.equal(opened.input, '[answer]');
  assert.match(opened.replies[0].text, /gate code 4471/);
  assert.match(opened.replies[0].publicText, /\[kept text\]/);
  assert.equal(drops.counts().locked, 1);
});

test('time gate is zoned and uses no tries; expiry caps at the line end', t => {
  const opens = Date.UTC(2026, 11, 18, 0);
  const { store, send, keep, drops } = fixture(new MemoryStore(), opens + 86_400_000);
  t.after(() => store.close());
  const token = keep('tell her the ring is in the blue mug, but only after Dec 18 9am Seoul time');
  assert.match(send(`OPEN ${token}`, bob, opens - 1)[0], /Asia\/Seoul/);
  assert.match(send(`OPEN ${token}`, bob, opens)[0], /ring is in the blue mug/);
  const firstNotice = store.pending(1, opens)[0];
  store.complete(firstNotice, { receivedAt: opens, kind: 'message', group: false, replies: [], outcome: 'complete' });
  const gated = keep('Keep: note; Ask: Dog? Answer: Bori; Open after: Dec 18 9am KST');
  assert.match(send(`OPEN ${gated}`, carol, opens - 1)[0], /^That opens/);
  assert.match(send(`OPEN ${gated}`, carol, opens)[0], /3 tries/);
  assert.match(send('Keep: note; Open after: Dec 20 9am KST')[0], /latest time allowed.*19 Dec/);
  assert.match(send(`OPEN ${gated}`, bob, opens + 86_400_000)[0], /^No drop/);
  assert.equal(drops.counts().expired, 1);
  assert.ok(store.pending(20, opens + 86_400_000).some(job =>
    (job.plan![0] as { text: string }).text.endsWith('expired unopened and was deleted.')));
});

test('seven-day expiry, cancel, STOP, attachments, and sender clarification', t => {
  const { store, send, keep, drops } = fixture();
  t.after(() => store.close());
  assert.deepEqual(send('metadata', alice, now, { attachments: true }), ['I can only keep text for now.']);
  assert.deepEqual(send('group text', alice, now, { group: true }), []);
  assert.match(send('Keep: definitely a note; Ask: Which dog?')[0], /^Please send the whole drop again/);
  assert.match(send('Bori')[0], /Nothing was kept/);
  assert.match(send('Ask: Which dog?')[0], /^Please send the whole drop again/);
  const token = keep('Keep: secret note; Ask: Which dog? Answer: Bori');
  assert.match(send(`CANCEL ${token}`, bob)[0], /^No drop/);
  assert.match(send(`CANCEL ${token}`)[0], /was deleted/);
  assert.match(send(`OPEN ${token}`, bob)[0], /^No drop/);
  const claimable = keep('another secret');
  const expires = keep('eventual deletion');
  assert.equal(drops.counts().kept, 3);
  assert.deepEqual(send('STOP'), []);
  assert.deepEqual(send('MINE'), []);
  assert.match(send(`OPEN ${claimable}`, bob)[0], /another secret/);
  assert.equal(store.pending(20, now).length, 0);
  assert.match(send(`OPEN ${expires}`, bob, now + week)[0], /^No drop/);
  assert.equal(drops.counts().expired, 1);
  assert.equal(store.pending(20, now + week).length, 0);
  assert.deepEqual(send('START', alice, now + week), [greeting]);
  assert.deepEqual(send('MINE', alice, now + week), ['You have no live drops.']);
  assert.match(send('a'.repeat(501), alice, now + week)[0], /1 to 500/);
});

test('the fifth unknown code mutes for one hour; SAMPLE stays openable and VAULT never locks', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (let i = 0; i < 4; i++) assert.match(send('OPEN AAAA', bob)[0], /^No drop/);
  assert.deepEqual(send('OPEN AAAA', bob), []);
  assert.deepEqual(send('START', bob, now + 3_599_999), []);
  assert.deepEqual(send('START', bob, now + 3_600_000), [greeting]);
  assert.match(send('OPEN SAMPLE', bob, now + 3_600_000)[0], /3 tries/);
  assert.deepEqual(send('wrong', bob, now + 3_600_000), ['Not it. 2 tries left.']);
  send('wrong', bob, now + 3_600_000);
  assert.match(send('wrong', bob, now + 3_600_000)[0], /^Locked/);
  assert.match(send('OPEN SAMPLE', bob, now + 3_600_000)[0], /3 tries/);
  assert.match(send('Postern', bob, now + 3_600_000)[0], /opened the sample/);
  for (const who of [alice, carol]) {
    assert.match(send('OPEN SAMPLE', who)[0], /keeper’s name/);
    assert.match(send('Postern', who)[0], /opened the sample/);
  }
  assert.match(send('OPEN VAULT')[0], /vault’s secret/);
  for (let i = 0; i < 8; i++) assert.match(send('unrelated')[0], /Try again/);
  assert.deepEqual(drops.counts(), { kept: 0, opened: 0, locked: 0, expired: 0, vaultAttempts: 8, vaultOpened: 0 });
});

test('setup, pending answers and queued payloads survive reopen without plaintext on disk', t => {
  const dir = mkdtempSync(join(tmpdir(), 'postern-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.sqlite');
  const f = fixture(new SQLiteStore(path));
  const secret = 'unique hidden 982p';
  const question = 'unique question 876p?';
  const answer = 'unique answer 654p';
  const text = `Keep: ${secret}; Ask: ${question} Answer: ${answer}`;
  const token = f.keep(text);
  f.send(`OPEN ${token}`, bob);
  const queued = event(text, alice, now);
  f.store.enqueue({ id: queued.eventId, event: queued, receivedAt: now,
    availableAt: now, cursor: 0, attempts: 0, dispatching: false }, ['fixture']);
  for (const file of readdirSync(dir)) {
    const bytes = readFileSync(join(dir, file));
    for (const value of [secret, question, answer]) assert.equal(bytes.includes(value), false);
  }
  f.store.close();
  const reopened = fixture(new SQLiteStore(path));
  t.after(() => reopened.store.close());
  assert.equal(reopened.store.pending(1, now)[0].event.text, text);
  assert.match(reopened.send(answer, bob)[0], /unique hidden 982p/);
  assert.match(reopened.send(`OPEN ${token}`, carol)[0], /^No drop/);
});

test('invalid extraction or provider failure keeps the entire note with the plain warning', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  const note = 'Ticket 77. Ask him which town, the answer is York';
  const valid = { content: 'Ticket 77.', question: 'Which town?', answers: ['York'] };
  let value: unknown;
  const drops = store.enableDrops({ ...config, extract: async () => {
    if (!value) throw new Error('provider unavailable');
    return value;
  } });
  for (value of [undefined, {}, { ...valid, answers: ['York', 'Hull'] }, { ...valid, answers: ['Yor'] },
    { ...valid, answers: ['77'] }, { ...valid, question: ' ' }, { ...valid, question: 'Was it York?' },
    { ...valid, question: 'Ticket 77. Which town?' }, { ...valid, content: note }, { ...valid, content: 'Different note' }, { ...valid, answers: ['York/Hull'] }]) {
    const input = event(note, alice, now);
    const prepared = await drops.prepare(input, now);
    const kept = drops.run(input, now, prepared).replies[0].text;
    assert.ok(kept.endsWith('\nNo question set, so anyone with the code can open it. To add one: Ask: … Answer: …'));
    const released = drops.run(event('OPEN ' + code(kept), bob, now), now);
    assert.equal(released.replies[0].text, `Here it is:\n${note}\n\nThat was the only copy; it is deleted now.`);
  }
  assert.match(drops.run(event('A plain note', alice, now), now).replies[0].text, /No question set/);
});

test('free-form alternatives use the original time gate and normalized answers', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  const calls: string[] = [];
  const drops = store.enableDrops({ ...config, extract: async text => {
    calls.push(text);
    return { content: 'Ticket 77.', question: 'Which street?', answers: ['STRASSE', 'Main'] };
  } });
  const send = async (text: string, who = alice, at = now) => {
    const input = event(text, who, at);
    const setup = await drops.prepare(input, at);
    return drops.run(input, at, setup).replies[0]?.text;
  };
  const note = 'Ticket 77. Which street? Straße/Main';
  const kept = await send(note + ' Open after: Dec 18 9am KST');
  assert.match(kept, /STRASSE \/ Main\), not before/);
  const open = 'OPEN ' + code(kept);
  assert.match(await send(open, bob), /That opens/);
  const at = Date.UTC(2026, 11, 18);
  assert.match(await send(open, bob, at), /Which street/);
  assert.match(await send('main!', bob, at), /Ticket 77/);
  await send('Keep: secret; Ask: Which street? Answer: Main');
  await send('OPEN SAMPLE');
  await send('ask him the password?');
  await send('OPEN VAULT');
  await send('What is the answer?');
  await send('STOP');
  await send(note);
  assert.deepEqual(calls, [note]);
});

test('four-second extraction deadline aborts an unresponsive request and warns the sender', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = new MemoryStore();
  t.after(() => store.close());
  let request: AbortSignal | undefined;
  const drops = store.enableDrops({ ...config, extract: async (_, signal) => {
    request = signal;
    return new Promise(() => {});
  } });
  const input = event('A note. Ask them the day, it is Friday.', alice, now);
  const pending = drops.prepare(input, now);
  t.mock.timers.tick(3999);
  assert.equal(request?.aborted, false);
  t.mock.timers.tick(1);
  const setup = await pending;
  assert.equal(request?.aborted, true);
  assert.deepEqual(setup, { content: 'A note. Ask them the day, it is Friday.' });
  assert.match(drops.run(input, now, setup).replies[0].text, /No question set/);
});

test('question, time, standing drops and sender notices have a single sentence ending', t => {
  const { store, send } = fixture();
  t.after(() => store.close());
  const messages: string[] = [];
  const ask = (text: string, who = alice, at = now) => {
    const replies = send(text, who, at);
    messages.push(...replies);
    return replies[0];
  };
  const plain = ask('Keep: Note. Ask: Who? Answer: Bob');
  assert.match(plain, /“Who\?” Expires/);
  ask('OPEN SAMPLE', carol);
  ask('Postern', carol);
  ask('OPEN VAULT', carol);
  const timed = ask('Keep: Note. Ask: Who? Answer: Bob Open after: Dec 18 9am KST');
  assert.match(timed, /“Who\?”, not before/);
  const token = code(timed);
  ask('OPEN ' + token, bob);
  const at = Date.UTC(2026, 11, 18);
  ask('OPEN ' + token, bob, at);
  for (let i = 0; i < 3; i++) ask('wrong', bob, at);
  ask('UNLOCK ' + token, alice, at);
  ask('Bob', bob, at);
  ask('MINE', alice, now + week);
  while (store.pending(10, now + week).length) {
    const job = store.pending(10, now + week)[0];
    messages.push((job.plan![0] as {text: string}).text);
    store.complete(job, { receivedAt: now, kind: 'message', group: false, replies: [], outcome: 'complete' });
  }
  for (const phrase of ['locked after', 'was opened', 'expired unopened', 'That opens', 'vault’s', 'opened the sample']) {
    assert.ok(messages.some(text => text.includes(phrase)));
  }
  for (const message of messages) assert.doesNotMatch(message, /[.!?]”?\./);
});
