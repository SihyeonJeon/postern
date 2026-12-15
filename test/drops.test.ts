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
      const result = drops.run(event(text, who, at, options), at);
      if (result.releaseId) drops.settleRelease(result.releaseId, who, 'accepted', at);
      return result;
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
    'Here it is:\nThe gift is under the stairs\n\nOpened once. Postern no longer keeps it.'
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
  assert.match(send('Keep: note; Open after: Dec 20 9am KST')[0], /latest I can open it.*18 Dec 2026, 23:59/);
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
  assert.match(send('Keep: ; Ask: Which dog?')[0], /^Please send the whole drop again/);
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
  assert.match(send('piano', bob, now + 3_600_000)[0], /Right, a piano/);
  for (const who of [alice, carol]) {
    assert.match(send('OPEN SAMPLE', who)[0], /I have keys/);
    assert.match(send('piano', who)[0], /Right, a piano/);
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

test('invalid extraction or provider failure with a cue withholds the invitation', async t => {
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
    const result = drops.run(input, now, prepared);
    assert.deepEqual(result.replies.map(r => r.text), [prompt]);
    assert.equal(drops.counts().kept, 0);
    drops.run(event('START', alice, now), now);
  }
  assert.match(drops.run(event('A plain note', alice, now), now).replies[0].text, /for anyone with the code/);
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
  assert.match(kept, /STRASSE or Main\)\. Opens after/);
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

test('four-second extraction deadline aborts an unresponsive request and asks for the missing answer', async t => {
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
  assert.deepEqual(setup, { content: 'A note. Ask them the day, it is Friday.', needsAnswer: true });
  assert.equal(drops.run(input, now, setup).replies[0].text, prompt);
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
  assert.match(plain, /“Who\?” \(answer: Bob\)\. Expires/);
  ask('OPEN SAMPLE', carol);
  ask('piano', carol);
  ask('OPEN VAULT', carol);
  const timed = ask('Keep: Note. Ask: Who? Answer: Bob Open after: Dec 18 9am KST');
  assert.match(timed, /“Who\?” \(answer: Bob\)\. Opens after/);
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
  for (const phrase of ['locked after', 'was opened', 'expired unopened', 'That opens', 'vault’s', 'Right, a piano']) {
    assert.ok(messages.some(text => text.includes(phrase)));
  }
  for (const message of messages) assert.doesNotMatch(message, /[.!?]”?\./);
});

const prompt = 'What answer should open it? Reply with just the answer, or NONE to keep it with no question.';

test('Dec 15 keeps a Dec 25 Seoul clue, Dec 23 opens, and Jan 2 is excluded', t => {
  const end = Date.UTC(2027, 0, 2);
  const { store, send } = fixture(new MemoryStore(), end);
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 15);
  const christmas = Date.UTC(2026, 11, 25);
  const kept = send('Keep: Holiday clue Open after: Dec 25 09:00 Seoul', alice, start)[0];
  assert.match(kept, /Opens after 25 Dec 2026, 09:00.*Expires 28 Dec 2026, 00:00 UTC/);
  assert.match(send('OPEN ' + code(kept), bob, christmas - 1)[0], /That opens/);
  assert.match(send('OPEN ' + code(kept), bob, christmas)[0], /Holiday clue/);
  assert.deepEqual(send('Keep: Too late Open after: 2027-01-02T00:00Z', alice, start),
    ['That time is too late. The latest I can open it is 1 Jan 2027, 23:59 UTC.']);
  const early = code(send('Keep: Judge clue', alice, Date.UTC(2026, 11, 22))[0]);
  assert.match(send('OPEN ' + early, bob, Date.UTC(2026, 11, 23))[0], /Judge clue/);
});

test('shed condition waits for Rex or NONE, without passing the follow-up to the extractor', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  const note = 'The gift is in the shed. Only let her open it if she knows our first pet.';
  const calls: string[] = [];
  const drops = store.enableDrops({ ...config, extract: async text => {
    calls.push(text);
    return { content: 'The gift is in the shed.', question: 'What was our first pet?', answers: [] };
  } });
  const send = async (text: string, who = alice) => {
    const input = event(text, who, now);
    return drops.run(input, now, await drops.prepare(input, now)).replies.map(r => r.text);
  };
  assert.deepEqual(await send(note), [prompt]);
  assert.equal(drops.counts().kept, 0);
  const kept = await send('Rex');
  assert.match(kept[0], /“What was our first pet\?” \(answer: Rex\)/);
  assert.match((await send('OPEN ' + code(kept[0]), bob))[0], /first pet/);
  assert.match((await send('rex', bob))[0], /in the shed/);
  assert.deepEqual(await send(note), [prompt]);
  const plain = await send('NONE');
  assert.match(plain[0], /for anyone with the code/);
  assert.match((await send('OPEN ' + code(plain[0]), carol))[0], /in the shed/);
  assert.equal((await send('Buy milk on the way home')).length, 2);
  assert.deepEqual(calls, [note, note]);
});

test('drafts expire at ten minutes and commands cancel them', t => {
  const { store, send, keep } = fixture();
  t.after(() => store.close());
  assert.deepEqual(send('Keep: definitely a note; Ask: Which dog?'), [prompt]);
  assert.match(send('Bori')[0], /answer: Bori/);
  const setup = 'Keep: In the shed. Ask: First pet? Answer:';
  for (const command of ['START', 'MINE', 'CANCEL AAAA', 'UNLOCK AAAA', 'OPEN AAAA', 'STOP']) {
    assert.deepEqual(send(setup), [prompt]);
    send(command);
    if (command === 'STOP') send('START');
    assert.match(send('New note')[0], /for anyone with the code/);
  }
  assert.deepEqual(send(setup), [prompt]);
  assert.match(send('Rex', alice, now + 600_000)[0], /for anyone with the code/);
  assert.deepEqual(send(setup), [prompt]);
  assert.match(send('Bori', alice, now + 599_999)[0], /answer: Bori/);
  const token = keep('Keep: Next. Ask: Where? Answer: Here / There');
  assert.match(send('MINE')[0], new RegExp('OPEN ' + token));
});

test('normalized command answers are refused at setup', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (const word of ['START', 'ｓｔｏｐ!', 'Mine', 'None', 'open', 'CANCEL', 'Pip / Unlock']) {
    assert.deepEqual(send('Keep: Clue Ask: Pet? Answer: ' + word), ['Pick an answer that is not a Postern command word.']);
  }
  assert.equal(drops.counts().kept, 0);
});

test('timeout without a cue and successful ordinary questions keep the plain warning', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = new MemoryStore();
  t.after(() => store.close());
  const drops = store.enableDrops({ ...config, extract: async text => text.includes('?')
    ? { content: text, question: '', answers: [] } : new Promise(() => {}) });
  for (const note of ['Hint: blue box', 'Can you buy milk?']) {
    const input = event(note, alice, now);
    const pending = drops.prepare(input, now);
    if (!note.includes('?')) t.mock.timers.tick(4000);
    const kept = drops.run(input, now, await pending).replies;
    assert.equal(kept.length, 2);
    assert.match(kept[0].text, /Opens once, for anyone with the code\./);
  }
});

test('SAMPLE accepts all four answers and web VAULT attempts stay private', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (const answer of ['piano', 'a piano', 'keyboard', 'a keyboard']) {
    assert.match(send('OPEN SAMPLE')[0], /I have keys but open no doors. What am I\?/);
    assert.deepEqual(send(answer), ['Here it is:\nRight, a piano. Gift hunters hide things under it all the time.\nNow leave a real clue for a friend: text START.']);
  }
  for (const text of ['OPEN VAULT', 'trial']) drops.run({ ...event(text, bob, now), source: 'web' }, now);
  assert.equal(drops.counts().vaultAttempts, 0);
});

test('web notices precede UNLOCK and the invitation stays in the browser', t => {
  const { store, drops } = fixture();
  t.after(() => store.close());
  const web = (text: string, who = alice) =>
    drops.run({ ...event(text, who, now), source: 'web' }, now).replies.map(r => r.text);
  const kept = web('Keep: Clue Ask: First pet? Answer: Rex');
  const token = code(kept[0]);
  assert.equal(kept[1], 'Your friend opens it in the right box: OPEN ' + token);
  web('OPEN ' + token, bob);
  for (let n = 0; n < 3; n++) web('wrong', bob);
  const replies = web('UNLOCK ' + token);
  assert.match(replies[0], /locked after/);
  assert.equal(replies[1], token + ' unlocked.');
  assert.match(web('Rex', bob)[0], /Here it is/);
  assert.match(web('MINE')[0], /was opened/);
});

test('a reserved phone drop survives restart and settles an interrupted send once', t => {
  const dir = mkdtempSync(join(tmpdir(), 'postern-reserved-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.sqlite');
  const f = fixture(new SQLiteStore(path));
  const token = f.keep('Keep: Private dispatch. Ask: Which pet? Answer: Rex');
  f.send('OPEN ' + token, bob);
  const answer = event('Rex', bob, now);
  const result = f.drops.run(answer, now);
  assert.ok(result.releaseId);
  assert.equal(f.drops.counts().opened, 0);
  assert.equal(f.store.pending(10, now).length, 0);
  assert.match(f.send('OPEN ' + token, carol)[0], /^No drop/);
  const job = { id: answer.eventId, event: answer, receivedAt: now, availableAt: now,
    cursor: 0, attempts: 0, dispatching: true, dropTurn: { releaseId: result.releaseId, replies: [result.replies[0].publicText] },
    plan: [{ kind: 'text' as const, text: result.replies[0].text }] };
  f.store.enqueue(job, ['interrupted']);
  f.store.close();
  const reopened = fixture(new SQLiteStore(path));
  t.after(() => reopened.store.close());
  const recovered = reopened.store.pending(1, now)[0];
  assert.equal(recovered.dispatching, true);
  reopened.store.complete(recovered, { receivedAt: now, kind: 'message', group: false, replies: [], outcome: 'uncertain' });
  reopened.drops.settleRelease(result.releaseId, bob, 'accepted', now);
  const pending = reopened.store.pending(10, now);
  assert.equal(pending.length, 1);
  assert.match((pending[0].plan![0] as { text: string }).text, /delivery was not confirmed/);
  assert.equal(reopened.drops.counts().opened, 0);
  assert.match(reopened.send('OPEN ' + token, carol)[0], /^No drop/);
});

test('encrypted drafts survive reopen and NONE removes only the question', t => {
  const dir = mkdtempSync(join(tmpdir(), 'postern-draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.sqlite');
  const f = fixture(new SQLiteStore(path));
  assert.deepEqual(f.send('Keep: Hidden draft 983. Ask: Secret pet 653? Open after: Dec 18 9am KST'), [prompt]);
  f.store.close();
  const bytes = readFileSync(path);
  assert.equal(bytes.includes('Hidden draft 983'), false);
  assert.equal(bytes.includes('Secret pet 653'), false);
  const reopened = fixture(new SQLiteStore(path));
  t.after(() => reopened.store.close());
  const token = reopened.keep('NONE');
  assert.match(reopened.send('OPEN ' + token, bob)[0], /That opens/);
  assert.match(reopened.send('OPEN ' + token, bob, Date.UTC(2026, 11, 18))[0], /Hidden draft 983/);
});

test('phone notices queued at the same instant follow event order', t => {
  const { store, send, keep } = fixture();
  t.after(() => store.close());
  const tokens = Array.from({length: 6}, (_, index) => keep('Keep: Clue ' + index));
  for (const token of tokens) send('OPEN ' + token, bob);
  for (const token of tokens) {
    const next = store.pending(10, now);
    assert.equal(next.length, 1);
    assert.ok((next[0].plan![0] as { text: string }).text.startsWith(token + ' was opened'));
    store.complete(next[0], { receivedAt: now, kind: 'message', group: false, replies: [], outcome: 'complete' });
  }
});
