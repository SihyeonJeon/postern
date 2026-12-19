import { DatabaseSync } from 'node:sqlite';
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
const code = (message: string) => /Wrapped as ([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}) 🎁/.exec(message)![1];

test('START and one follow-up produce two bubbles, and a bare lowercase code burns the drop', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  assert.deepEqual(send('start'), [greeting]);
  const kept = send('The gift is under the stairs');
  const token = code(kept[0]);
  assert.equal(kept.length, 2);
  assert.equal(kept[1], `https://example.test/o/${token}`);
  assert.deepEqual(send(token.toLowerCase(), bob), [
    'Here it is:\nThe gift is under the stairs'
  ]);
  assert.match(send(`OPEN ${token}`, carol)[0], /^No gift/);
  assert.equal(drops.counts().opened, 1);
  assert.match((store.pending(20, now)[0].plan!.at(-1) as { text: string }).text, /was unwrapped at/);
});

test('question, exact Unicode comparison, length checks, global lock and owner-only unlock', t => {
  const { store, step, send, keep, drops } = fixture();
  t.after(() => store.close());
  const token = keep('Keep: gate code 4471. Ask: what was our first dog called? Answer: Bori / Straße');
  assert.match(send(`MINE`)[0], /first dog called/);
  assert.doesNotMatch(send('MINE')[0], /4471|Straße/);
  assert.match(send(`open ${token.toLowerCase()}`, bob)[1], /first dog called.*3 tries/);
  assert.deepEqual(send('x'.repeat(61), bob), ['Just the answer, please. 3 tries left.']);
  assert.deepEqual(send('a\nb', bob), ['Just the answer, please. 3 tries left.']);
  assert.deepEqual(send('wrong', bob), ['Not quite. 2 tries left.']);
  assert.deepEqual(send('Bori please', bob), ['Not quite. 1 try left.']);
  assert.deepEqual(send('x'.repeat(61), bob), ['Just the answer, please. 1 try left.']);
  assert.deepEqual(send('wrong again', bob), [`Locked. Ask the person who sent it to text UNLOCK ${token}.`]);
  assert.match(send(`OPEN ${token}`, carol)[0], /^Locked/);
  assert.match(send(`UNLOCK ${token}`, carol)[0], /^No gift/);
  assert.match(send(`UNLOCK ${token}`)[0], /unlocked/);
  assert.match(send(`OPEN ${token}`, carol)[1], /3 tries/);
  const opened = step('  ＳＴＲＡＳＳＥ！  ', carol);
  assert.equal(opened.input, '[answer]');
  assert.match(opened.replies[1].text, /gate code 4471/);
  assert.match(opened.replies[1].publicText, /\[kept text\]/);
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
  assert.match(send(`OPEN ${gated}`, carol, opens)[1], /3 tries/);
  assert.match(send('Keep: note; Open after: Dec 20 9am KST')[0], /latest I can open it.*18 Dec 2026, 23:59/);
  assert.match(send(`OPEN ${gated}`, bob, opens + 86_400_000)[0], /^No gift/);
  assert.equal(drops.counts().expired, 1);
  assert.ok(store.pending(20, opens + 86_400_000).some(job =>
    (job.plan!.at(-1) as { text: string }).text.endsWith('expired unopened and was deleted.')));
});

test('seven-day expiry, cancel, STOP, attachments, and sender clarification', t => {
  const { store, send, keep, drops } = fixture();
  t.after(() => store.close());
  assert.deepEqual(send('metadata', alice, now, { attachments: true }), ['I can wrap a photo or a note.']);
  assert.deepEqual(send('group text', alice, now, { group: true }), []);
  assert.match(send('Keep: ; Ask: Which dog?')[0], /^Please send the whole drop again/);
  assert.match(send('Bori')[0], /Nothing was kept/);
  assert.deepEqual(send('Ask: Which dog?'), [prompt]);
  send('START');
  const token = keep('Keep: secret note; Ask: Which dog? Answer: Bori');
  assert.match(send(`CANCEL ${token}`, bob)[0], /^No gift/);
  assert.match(send(`CANCEL ${token}`)[0], /was deleted/);
  assert.match(send(`OPEN ${token}`, bob)[0], /^No gift/);
  const claimable = keep('another secret');
  const expires = keep('eventual deletion');
  assert.equal(drops.counts().kept, 3);
  assert.deepEqual(send('STOP'), []);
  assert.deepEqual(send('MINE'), []);
  assert.match(send(`OPEN ${claimable}`, bob)[0], /another secret/);
  assert.equal(store.pending(20, now).length, 0);
  assert.match(send(`OPEN ${expires}`, bob, now + week)[0], /^No gift/);
  assert.equal(drops.counts().expired, 1);
  assert.equal(store.pending(20, now + week).length, 0);
  assert.deepEqual(send('START', alice, now + week), [greeting]);
  assert.deepEqual(send('MINE', alice, now + week), ['You have no live gifts.']);
  assert.match(send('a'.repeat(501), alice, now + week)[0], /1 to 500/);
});

test('the fifth unknown code mutes for one hour; SAMPLE stays openable and VAULT never locks', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (let i = 0; i < 4; i++) assert.match(send('OPEN AAAA', bob)[0], /^No gift/);
  assert.deepEqual(send('OPEN AAAA', bob), []);
  assert.deepEqual(send('START', bob, now + 3_599_999), []);
  assert.deepEqual(send('START', bob, now + 3_600_000), [greeting]);
  assert.match(send('OPEN SAMPLE', bob, now + 3_600_000)[1], /3 tries/);
  assert.deepEqual(send('wrong', bob, now + 3_600_000), ['Not quite. 2 tries left.']);
  send('wrong', bob, now + 3_600_000);
  assert.match(send('wrong', bob, now + 3_600_000)[0], /^Locked/);
  assert.match(send('OPEN SAMPLE', bob, now + 3_600_000)[1], /3 tries/);
  assert.match(send('piano', bob, now + 3_600_000)[1], /Right, a piano/);
  for (const who of [alice, carol]) {
    assert.match(send('OPEN SAMPLE', who)[1], /I have keys/);
    assert.match(send('piano', who)[1], /Right, a piano/);
  }
  assert.match(send('OPEN VAULT')[0], /vault’s secret/);
  for (let i = 0; i < 8; i++) assert.match(send('unrelated')[0], /Try again/);
  assert.deepEqual(drops.counts(), { kept: 0, opened: 0, locked: 0, expired: 0, vaultAttempts: 8, vaultOpened: 0, returned: 0, wrappedBack: 0, promoOpened: 0 });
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
  assert.match(reopened.send(answer, bob)[1], /unique hidden 982p/);
  assert.match(reopened.send(`OPEN ${token}`, carol)[0], /^No gift/);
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
  assert.match(drops.run(event('A plain note', alice, now), now).replies[0].text, /for anyone with the card/);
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
    return drops.run(input, at, setup).replies.find(r => r.publicText !== '[image]' && r.text !== 'Right answer 🎉')?.text;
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
    messages.push((job.plan!.at(-1) as {text: string}).text);
    store.complete(job, { receivedAt: now, kind: 'message', group: false, replies: [], outcome: 'complete' });
  }
  for (const phrase of ['locked after', 'was unwrapped at', 'expired unopened', 'That opens', 'vault’s', 'Right, a piano']) {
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
  assert.match((await send('OPEN ' + code(kept[0]), bob))[1], /first pet/);
  assert.match((await send('rex', bob))[1], /in the shed/);
  assert.deepEqual(await send(note), [prompt]);
  const plain = await send('NONE');
  assert.match(plain[0], /for anyone with the card/);
  assert.match((await send('OPEN ' + code(plain[0]), carol))[0], /in the shed/);
  assert.equal((await send('Buy milk on the way home')).length, 2);
  assert.deepEqual(calls, [note, note]);
});

test('drafts expire at thirty minutes and commands cancel them', t => {
  const { store, send, keep } = fixture();
  t.after(() => store.close());
  assert.deepEqual(send('Keep: definitely a note; Ask: Which dog?'), [prompt]);
  assert.match(send('Bori')[0], /answer: Bori/);
  const setup = 'Keep: In the shed. Ask: First pet? Answer:';
  for (const command of ['START', 'MINE', 'CANCEL AAAA', 'UNLOCK AAAA', 'OPEN AAAA', 'STOP']) {
    assert.deepEqual(send(setup), [prompt]);
    send(command);
    if (command === 'STOP') send('START');
    // The text right after an unknown code is treated as an answer once.
    if (command === 'OPEN AAAA') assert.match(send('Rex')[0], /^No gift is open here/);
    assert.match(send('New note')[0], /for anyone with the card/);
  }
  assert.deepEqual(send(setup), [prompt]);
  assert.match(send('Rex', alice, now + 1_800_000)[0], /for anyone with the card/);
  assert.deepEqual(send(setup), [prompt]);
  assert.match(send('Bori', alice, now + 1_799_999)[0], /answer: Bori/);
  const token = keep('Keep: Next. Ask: Where? Answer: Here / There');
  assert.match(send('MINE')[0], new RegExp('UNWRAP ' + token));
});

test('normalized command answers are refused at setup', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (const word of ['START', 'ｓｔｏｐ!', 'Mine', 'None', 'open', 'CANCEL', 'Pip / Unlock']) {
    assert.deepEqual(send('Keep: Clue Ask: Pet? Answer: ' + word), ["Pick an answer that isn't a Postern command word."]);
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
    assert.match(kept[0].text, /Opens once, for anyone with the card\./);
  }
});

test('SAMPLE accepts all four answers and web VAULT attempts stay private', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (const answer of ['piano', 'a piano', 'keyboard', 'a keyboard']) {
    assert.match(send('OPEN SAMPLE')[1], /I have keys but open no doors. What am I\?/);
    assert.deepEqual(send(answer), ['Right answer 🎉', 'Here it is:\nRight, a piano. Gift hunters hide things under it all the time.\nNow leave a real clue for a friend: text START.']);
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
  assert.equal(kept[1], 'In the Your friend box, send: UNWRAP ' + token);
  web('OPEN ' + token, bob);
  for (let n = 0; n < 3; n++) web('wrong', bob);
  const replies = web('UNLOCK ' + token);
  assert.match(replies[0], /locked after/);
  assert.equal(replies[1], token + ' unlocked.');
  assert.match(web('Rex', bob)[1], /Here it is/);
  assert.match(web('MINE')[0], /was unwrapped at/);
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
  assert.match(f.send('OPEN ' + token, carol)[0], /^No gift/);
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
  assert.match((pending[0].plan!.at(-1) as { text: string }).text, /delivery wasn't confirmed/);
  assert.equal(reopened.drops.counts().opened, 0);
  assert.match(reopened.send('OPEN ' + token, carol)[0], /^No gift/);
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
    assert.ok((next[0].plan!.at(-1) as { text: string }).text.startsWith(token + ' was unwrapped at'));
    store.complete(next[0], { receivedAt: now, kind: 'message', group: false, replies: [], outcome: 'complete' });
  }
});

const firstPhoto = { type: 'image/jpeg', data: Buffer.from('private first photo fixture').toString('base64') };
const secondPhoto = { type: 'image/png', data: Buffer.from('private second photo fixture').toString('base64') };

test('photo then note then question, replacement, emoji alias and 30-day history', t => {
  const { store, drops, send } = fixture();
  t.after(() => store.close());
  const photo = (value: typeof firstPhoto) => drops.run(event('', alice, now, { attachments: true }), now, undefined, value);
  assert.equal(photo(firstPhoto).replies[0].text,
    'Got the photo. Now the question and answer, like: Ask: our first trip? Answer: Jeju. Or NONE for no question.');
  assert.equal(photo(secondPhoto).replies[0].text, 'Swapped the photo.');
  send('Dinner is on me tonight.');
  const at = now + 179_999;
  const kept = send('Ask: where did we first meet? Answer: Busan / Pusan', alice, at);
  const token = code(kept[0]);
  assert.deepEqual(kept, [
    `Wrapped as ${token} 🎁 Opens once for “where did we first meet?” (answer: Busan or Pusan). Inside: a note and a photo. Expires 21 Dec 2026, 00:02 UTC.\nForward the card below to them, or send me their number. MINE lists your gifts.`,
    'https://example.test/o/' + token
  ]);
  assert.deepEqual(send('   🎁 Unwrap ' + token.toLowerCase() + '  ', bob, at), [
    '[[img:/img/arrived.jpg]]', 'A gift for you 🎁\nAnswer to unwrap it: “where did we first meet?” You have 3 tries.'
  ]);
  const result = drops.run(event('Pusan', bob, at), at);
  assert.deepEqual(result.replies.map(r => r.text), ['Right answer 🎉', 'Here it is:\nDinner is on me tonight.',
    '[photo]']);
  assert.deepEqual(drops.releasePhoto(result.releaseId!), secondPhoto);
  drops.settleRelease(result.releaseId!, bob, 'accepted', at);
  assert.equal(drops.releasePhoto(result.releaseId!), undefined);
  assert.equal(drops.claim(token, at + 30 * 86400000 - 1), at);
  assert.equal(drops.claim(token, at + 30 * 86400000), undefined);
});

test('text then photo within three minutes, missing answer and photo-only NONE', t => {
  const { store, drops, send } = fixture();
  t.after(() => store.close());
  const photo = (at: number, text = '') =>
    drops.run(event(text, alice, at, { attachments: true }), at, undefined, firstPhoto).replies.map(r => r.text);
  assert.deepEqual(send('Ask: our first trip? Answer: Jeju'), ['What goes inside? Send a note or a photo.']);
  const kept = photo(now + 179_999);
  assert.match(kept[0], /answer: Jeju\)\. Inside: a photo\./);
  assert.match(send('unwrap ' + code(kept[0]), bob, now + 179_999)[1], /our first trip/);
  assert.deepEqual(send('jeju', bob, now + 179_999), [
    'Right answer 🎉', '[photo]'
  ]);
  assert.deepEqual(send('Keep: Text first. Ask: Pet?'), [prompt]);
  assert.deepEqual(photo(now + 1000), [prompt]);
  assert.match(send('Rex', alice, now + 2000)[0], /answer: Rex\)\. Inside: a note and a photo/);
  photo(now);
  const plain = send('NONE')[0];
  assert.match(plain, /for anyone with the card\. Inside: a photo\./);
  assert.equal(send('🎁 ' + code(plain), bob)[1], '[photo]');
  assert.deepEqual(photo(now, 'Ask: Pet?'), [prompt]);
  assert.match(send('Rex')[0], /Inside: a photo/);
  assert.deepEqual(send('Ask: Day? Answer: Friday'), ['What goes inside? Send a note or a photo.']);
  assert.match(send('Keep: A note')[0], /“Day\?” \(answer: Friday\)/);
});

test('encrypted photo survives reopen and is removed on cancel, expiry, timeout, release and STOP', t => {
  const dir = mkdtempSync(join(tmpdir(), 'postern-photo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.sqlite');
  let f = fixture(new SQLiteStore(path));
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => db.close());
  const count = () => db.prepare('SELECT count(*) AS n FROM drop_photos').get()!.n;
  const add = () => f.drops.run(event('', alice, now, { attachments: true }), now, undefined, firstPhoto);
  add();
  assert.equal(count(), 1);
  f.store.close();
  for (const file of readdirSync(dir)) assert.ok(!readFileSync(join(dir, file)).includes(firstPhoto.data));
  f = fixture(new SQLiteStore(path));
  t.after(() => f.store.close());
  const first = f.keep('NONE');
  assert.equal(count(), 1);
  const opened = f.drops.run(event('OPEN ' + first, bob, now), now);
  assert.deepEqual(f.drops.releasePhoto(opened.releaseId!), firstPhoto);
  f.drops.settleRelease(opened.releaseId!, bob, 'accepted', now);
  assert.equal(count(), 0);
  add();
  f.send('CANCEL ' + f.keep('NONE'));
  assert.equal(count(), 0);
  add();
  const expiring = f.keep('NONE');
  assert.equal(f.drops.claim(expiring, now + week), undefined);
  f.drops.sweep(now + week);
  assert.equal(count(), 0);
  add();
  f.drops.sweep(now + 1_800_000);
  assert.equal(count(), 0);
  add();
  f.send('STOP');
  assert.equal(count(), 0);
  f.drops.sweep(now + 30 * 86400000);
  assert.deepEqual(db.prepare('SELECT * FROM unwrapped').all(), []);
});

test('sender labels support Unicode, anonymous defaults, draft completion and number validation', t => {
  const { store, step, send, drops } = fixture();
  t.after(() => store.close());
  const name = '봄'.repeat(40);
  assert.match(send('Keep: Just a note')[0], /^Wrapped as \w{4} 🎁 Opens once, for anyone with the card\. Expires/);
  assert.match(send('Keep: Secret From: ' + name + '봄')[0], /send the whole drop/);
  send('START');
  const phoneError = 'That number looks off. Send it like To: +82 10 1234 5678, or leave To: out.';
  for (const value of ['', 'abc', '+010', '+1234567890123456', '010-12', '+1 23abc']) {
    assert.deepEqual(send('Keep: Private To: ' + value), [phoneError]);
  }
  assert.match(send('To: +82 10-1234-5678 From: ' + name + ' Ask: Pet? Answer: Bori')[0], /What goes inside/);
  const unknown = step('A small gift');
  assert.equal(unknown.direct, undefined);
  assert.ok(unknown.replies[0].text.includes(' From: ' + name + '.'));
  assert.match(unknown.replies[0].text, /They haven't texted Postern before, so I can't text them first\. Forward the card below\./);
  assert.equal(drops.counts().kept, 2);
  for (const [to, handle] of [['+82 10-1234-5678', '+821012345678'], ['010-1234-5678', '+821012345678'],
    ['(415) 555-0100', '+14155550100'], ['+442071234567', '+442071234567']]) {
    send('MINE', handle);
    const gift = step('Keep: Private To: ' + to);
    assert.equal(gift.direct?.to, handle);
    assert.equal(gift.direct?.text, handle.startsWith('+82')
      ? '선물이 도착했어요 🎁 열어 보려면 OK라고 답해 주세요.'
      : 'A gift for you 🎁 Reply OK to unwrap it.');
  }
});

test('free-form attribution is verbatim, preserves challenges and cannot set a destination', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  const drops = store.enableDrops({ ...config, extract: async text => ({
    content: 'The gift is this photo.', from: text.includes('Minji') ? 'Minji' : 'your secret admirer',
    question: text.includes('Pet?') ? 'Pet?' : '', answers: text.includes('Pet?') ? ['Rex'] : [], to: bob
  }) });
  for (const [tail, name] of [["it's from Minji", 'Minji'], ['from your secret admirer. Pet? Rex', 'your secret admirer'],
    ['from Minji Ask: Pet? Answer: Rex', 'Minji'], ['from another person', 'anonymous']]) {
    const input = event('The gift is this photo. ' + tail, alice, now);
    const result = drops.run(input, now, await drops.prepare(input, now));
    assert.ok(name === 'anonymous' ? !result.replies[0].text.includes('From:') : result.replies[0].text.includes(' From: ' + name + '.'));
    assert.equal(result.direct, undefined);
    assert.doesNotMatch(result.replies[0].publicText, /Minji|admirer/);
    const opened = drops.run(event('OPEN ' + code(result.replies[0].text), bob, now), now);
    if (tail.includes('Pet?')) {
      assert.ok(opened.replies[1].text.startsWith(name + ' wrapped a gift'));
      assert.match(opened.replies[1].publicText, /^\[name\]/);
      assert.equal(drops.run(event('Rex', bob, now), now).replies[1].text, 'Here it is:\nThe gift is this photo.');
      drops.run(event('START', bob, now), now);
    }
  }
});

test('direct aliases open the latest wrapped gift for this handle only and never call extraction', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  let calls = 0;
  const drops = store.enableDrops({ ...config, extract: async () => ++calls });
  const send = async (text: string, who = bob) => {
    const input = event(text, who, now);
    return drops.run(input, now, await drops.prepare(input, now));
  };
  const aliases = ['OK', 'yes', 'Start', '🎁 start', 'open', 'unwrap', ' give me the question ', '🎁question'];
  for (const alias of aliases) {
    await send('START');
    const result = await send(alias);
    assert.ok(!result.releaseId);
    assert.notEqual(result.input, 'OPEN [code]');
    if (alias.toLowerCase().endsWith('start')) assert.equal(result.replies[0].text, greeting);
  }
  await send('START');
  for (const label of ['first', 'second']) {
    const gift = await send('Keep: ' + label + ' To: ' + bob + ' Ask: ' + label + '? Answer: Rex', alice);
    drops.delivered(gift.direct!);
  }
  assert.equal((await send('START', carol)).replies[0].text, greeting);
  for (const alias of aliases) {
    assert.match((await send(alias)).replies[1].text, /“second\?”/);
  }
  const release = await send('Rex');
  drops.settleRelease(release.releaseId!, bob, 'accepted', now);
  assert.match((await send('OK')).replies[1].text, /“first\?”/);
  assert.equal(calls, 0);
});

test('known handles backfill from legacy owners and direct routing only indexes hashes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'direct-postern-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'case.db');
  const old = fixture(new SQLiteStore(path));
  old.send('START', bob);
  old.store.close();
  const db = new DatabaseSync(path);
  db.exec('DROP TABLE drop_known');
  t.after(() => db.close());
  const f = fixture(new SQLiteStore(path));
  t.after(() => f.store.close());
  const wrapped = f.step('From: SecretName To: ' + bob + ' Keep: For you');
  assert.equal(wrapped.direct?.to, bob);
  f.drops.delivered(wrapped.direct!);
  for (const table of ['drop_known', 'drop_direct']) {
    const rows = db.prepare('SELECT * FROM ' + table).all();
    assert.ok(rows.some(row => row.hash === f.drops.handleHash(bob)));
    assert.ok(!JSON.stringify(rows).includes(bob));
  }
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM drops').all()), /SecretName|12025550102/);
  f.send('STOP', bob);
  assert.equal(f.step('Keep: For you To: ' + bob).direct, undefined);
});

test('a photo draft can receive a free-form sender attribution alone', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  const drops = store.enableDrops({ ...config, extract: async () =>
    ({ from: 'Minji', content: '', question: '', answers: [] }) });
  drops.run(event('', alice, now, { attachments: true }), now, undefined, { type: 'image/png', data: 'AA==' });
  const name = event("it's from Minji", alice, now);
  drops.run(name, now, await drops.prepare(name, now));
  const wrapped = drops.run(event('NONE', alice, now), now);
  assert.match(wrapped.replies[0].text, /From: Minji\. Inside: a photo\./);
});

const korean = '+821012345678';

test('phone language follows each participant, including the opening receipt and the Seoul date', t => {
  const { store, send, step, drops } = fixture();
  t.after(() => store.close());
  const at = Date.UTC(2026, 11, 15, 8, 42);
  assert.equal(send('시작', alice, at)[0], greeting);
  assert.equal(send('START', korean, at)[0],
    'Postern이에요 🎁 누구에게 무엇을 포장할까요? 편하게 말해 주세요. 메모, 사진, 둘 다 좋아요. 상대만 아는 질문은 제가 물어볼게요.');
  const gift = step('오늘 저녁은 내가 살게. 질 문 ： 우리 처음 만난 곳? 정 답： 부산 / Busan', korean, at);
  const token = gift.replies[0].text.slice(0, 4);
  assert.equal(gift.replies[0].text, `${token}로 포장했어요 🎁 “우리 처음 만난 곳?”의 답(부산 또는 Busan)을 맞히면 한 번 열려요. 만료: 12월 22일 오후 5:42.\n아래 카드를 상대에게 전달하거나 상대 번호를 보내 주세요. 내 선물 목록은 MINE.`);
  assert.doesNotMatch(gift.replies[0].publicText, /부산|Busan|처음|저녁/);
  assert.match(send('열기 ' + token, bob, at)[1], /^A gift for you 🎁/);
  assert.equal(send('Busan', bob, at)[1], 'Here it is:\n오늘 저녁은 내가 살게.');
  assert.deepEqual(store.pending(1, at)[0].plan!.at(-1),
    { kind: 'text', text: `${token} 선물이 12월 15일 오후 5:42에 열렸어요. 1번 만에 맞혔어요.` });
  const web = drops.run({ ...event('시작', korean, at), source: 'web' }, at);
  assert.equal(web.replies[0].text, greeting);
});

test('direct gifts use recipient language and aliases without passing replies to extraction', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  let calls = 0;
  const drops = store.enableDrops({ ...config, extract: async () => ++calls });
  const send = async (text: string, who = korean) => {
    const input = event(text, who, now);
    return drops.run(input, now, await drops.prepare(input, now));
  };
  assert.match((await send('시작')).replies[0].text, /^Postern이에요/);
  const gift = await send('Private 보낸사람： 민지 받 는 사 람 : 010-1234-5678 질문: Pet? 답: Pip', alice);
  assert.equal(gift.direct!.to, korean);
  assert.equal(gift.direct!.text, '민지님이 선물을 포장해 보냈어요 🎁 질문을 보려면 OK라고 답해 주세요.');
  assert.match(gift.direct!.success.text, /Sent straight to them/);
  assert.doesNotMatch(gift.direct!.success.publicText, /Private|민지|1234|Pet|Pip/);
  drops.delivered(gift.direct!);
  for (const alias of ['네', ' 응 ', '🎁 질문', '시작', 'OK', '열기 ' + gift.direct!.code]) {
    const result = await send(alias);
    assert.equal(result.replies[1].text, '민지님이 선물을 포장해 보냈어요 🎁\n답을 맞히면 열려요: “Pet?” 기회는 3번이에요.');
    assert.doesNotMatch(result.replies[1].publicText, /민지|Pet/);
  }
  assert.equal((await send('wrong')).replies[0].text, '아쉬워요. 2번 남았어요.');
  assert.match((await send('네')).replies[1].text, /기회는 2번이에요/);
  const opened = await send('Pip');
  assert.deepEqual(opened.replies.map(r => r.text), [
    '정답이에요 🎉', '선물이 열렸어요:\nPrivate'
  ]);
  assert.equal(opened.replies[1].publicText, '선물이 열렸어요:\n[kept text]');
  drops.settleRelease(opened.releaseId!, korean, 'accepted', now);
  assert.match((store.pending(1, now)[0].plan!.at(-1) as { text: string }).text, /was unwrapped at/);
  assert.equal(calls, 0);
});

test('anonymous Korean invitation, and Korean sender to an English phone', t => {
  const { store, send, step } = fixture();
  t.after(() => store.close());
  assert.equal(send('MINE', korean)[0], '보관 중인 선물이 없어요.');
  const gift = step('Clue To: ' + korean + ' Ask: Dog? Answer: Oscar');
  assert.equal(gift.direct!.text, '선물이 도착했어요 🎁 질문을 보려면 OK라고 답해 주세요.');
  assert.equal(send('OPEN ' + gift.direct!.code, korean)[1], '선물이 도착했어요 🎁\n답을 맞히면 열려요: “Dog?” 기회는 3번이에요.');
  send('시작', korean);
  const direct = step('메모 보낸 사람: 소희 받는 사람: ' + alice, korean).direct!;
  assert.equal(direct.text, '소희 wrapped a gift for you 🎁 Reply OK to unwrap it.');
  assert.match(direct.success.text, /카드만 있으면 누구나 한 번 열 수 있어요\. 보낸 사람: 소희\./);
  assert.match(direct.success.text, /상대에게 바로 보냈어요\. 아래 카드로도 열 수 있어요\./);
});

test('both languages refuse command words as answers, including alternatives', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (const word of ['question', 'Give Me The Question', '질문', '시작', 'UNWRAP']) {
    assert.equal(send('Note Ask: Which? Answer: Rex / ' + word)[0], "Pick an answer that isn't a Postern command word.");
    assert.equal(send('메모 질문： 무엇? 답： ' + word, korean)[0], 'Postern 명령어는 답으로 쓸 수 없어요. 다른 답을 골라 주세요.');
  }
  assert.equal(drops.counts().kept, 0);
});

test('Korean free text reaches one extraction call and labeled setup bypasses it', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  const note = '오늘 저녁은 내가 살게.';
  const question = '우리 처음 만난 곳?';
  const calls: string[] = [];
  const drops = store.enableDrops({ ...config, extract: async text => {
    calls.push(text);
    return { content: note, question, answers: ['부산'] };
  } });
  const plain = event(note + ' ' + question + ' 부산', korean, now);
  const setup = await drops.prepare(plain, now);
  assert.match(drops.run(plain, now, setup).replies[0].text, /“우리 처음 만난 곳\?”의 답\(부산\)/);
  await drops.prepare(event(note + ' 질문: ' + question + ' 답: 부산', korean, now), now);
  assert.deepEqual(calls, [plain.text]);
});

const proposal = { note: null, question: null, answers: null, to: null,
  open_after: null, wrong_reply: null, tries: null, fail_text: null, photo_is: null, action: 'update', reply: 'Private follow-up', offtopic: false };

function agentFixture(t: import('node:test').TestContext, lineEnd?: number) {
  const store = new MemoryStore();
  t.after(() => store.close());
  const inputs: Parameters<import('../src/drop-agent.ts').SenderAgent>[0][] = [];
  let response: unknown;
  const drops = store.enableDrops({ ...config, lineEnd, agent: async input => {
    inputs.push(input);
    if (response instanceof Error) throw response;
    return response;
  } });
  async function send(text: string, patch: object = {}, who = alice, at = now, photo = false) {
    // Sender name and anonymity left the agent schema in 2.0.0; older cases still pass them and they are dropped here.
    const { from: _from, anonymous: _anonymous, ...rest } = patch as Record<string, unknown>;
    response = patch instanceof Error ? patch : { ...proposal, ...rest };
    const e = event(text, who, at, { attachments: photo });
    return drops.run(e, at, await drops.prepare(e, at), photo ? firstPhoto : undefined);
  }
  return { send, inputs, drops };
}

test('agent gets text and flags only, remembers four turns and validates older sender text locally', async t => {
  const { send, inputs } = agentFixture(t);
  await send('정답 Ｓtraße!', {}, korean);
  await send('', {}, korean, now, true);
  for (const text of ['메모', '변경', '문의']) await send(text, { note: '메모' }, korean);
  const gift = await send('질문은 길 이름?', { action: 'wrap', question: '길 이름?', answers: ['STRASSE'] }, korean);
  assert.match(gift.replies[0].text, /STRASSE/);
  assert.doesNotMatch(gift.replies[0].publicText, /STRASSE|길 이름/);
  assert.equal(inputs[1].photo_attached, true);
  assert.equal(inputs[5].draft.photo, true);
  assert.equal(inputs[5].language, 'ko');
  assert.equal(inputs[5].zone, 'Asia/Seoul');
  assert.equal(inputs[5].local_time, '2026-12-14T09:00:00+09:00');
  assert.deepEqual(inputs[5].messages, ['', '메모', '변경', '문의']);
  assert.ok(!JSON.stringify(inputs).includes(firstPhoto.data));
  assert.doesNotMatch(JSON.stringify(inputs), /https:|Private follow-up/);
  assert.equal(gift.replies.length, 2);
  await send('Next note');
  assert.equal(inputs.at(-1)!.zone, 'UTC');
});

test('agent rejects invalid changes atomically and only accepts grounded answers', async t => {
  const { send, inputs, drops } = agentFixture(t, now + week);
  const first = await send('Keep my note and ask Pet?', { note: 'my note', question: 'Pet?' });
  assert.deepEqual(first.replies, [{ text: proposal.reply, publicText: '[reply]' }]);
  const invalid = [{ answers: ['invented'] }, { answers: ['Pip', 'fake'] }, { answers: ['시작'] },
    { note: 'a'.repeat(501) }, { open_after: '2026-12-21T00:00:00Z' },
    { open_after: '2026-12-16T07:00' }, { open_after: '2026-02-30T07:00:00Z' },
    { reply: 'x'.repeat(281) }, { extra: 'field' }, { answers: [] }];
  for (const patch of invalid) {
    const result = await send('Pip, 시작, OK!', { action: 'wrap', note: 'altered', answers: ['Pip'], ...patch });
    assert.deepEqual(result.replies.map(r => r.text), [prompt]);
    assert.equal(inputs.at(-1)!.draft.note, 'my note');
    assert.equal(inputs.at(-1)!.draft.answers, null);
  }
  assert.match((await send('text 12', { to: '12' })).replies[0].text, /number looks off/);
  assert.equal(drops.counts().kept, 0);
  const wrapped = await send('P.I.P!', { action: 'wrap', answers: ['pip'], open_after: '2026-12-16T07:00:00.000Z' });
  assert.match(wrapped.replies[0].text, /Pet.*answer: pip.*Opens after 16 Dec/);
  assert.deepEqual(inputs.at(-1)!.messages, ['Keep my note and ask Pet?']);
});

test('sender controls, complete labels, pending direct gifts and recipient answers stay local', async t => {
  const { send, inputs, drops } = agentFixture(t);
  for (const cmd of ['', 'STOP', 'START', '시작', 'MINE', 'CANCEL AAAA', 'UNLOCK AAAA', '🎁 BBBB',
    'OPEN ABCD', 'UNWRAP ABCD', '열기 ABCD']) await send(cmd);
  await send('START', {}, bob);
  // Labels finish the gift without the agent and without a question about the sender.
  const labeled = await send('My note. Ask: Pet? Answer: Pip');
  assert.equal(inputs.length, 0);
  assert.match(labeled.replies[0].text, /answer: Pip/);
  inputs.length = 0;
  const quoted = await send('Wrap this note for Sam: "See you at six". Ask: Bike? Answer: Red From: Al');
  assert.match(quoted.replies[0].text, /^Wrapped as/);
  assert.equal(inputs.length, 0);
  const wrapped = await send('Send “hi” to (202) 555-0102 from Bea. Pet? Pip', {
    action: 'wrap', note: 'hi', question: 'Pet?', answers: ['Pip'], from: 'Bea', to: '(202) 555-0102'
  });
  assert.equal(wrapped.direct?.to, bob);
  assert.match(wrapped.direct!.text, /^A gift for you 🎁/);
  drops.delivered(wrapped.direct!);
  await send('OK', {}, bob);
  await send('Not my guess', {}, bob);
  assert.ok((await send('Pip', {}, bob)).releaseId);
  assert.equal(inputs.length, 1);
  await send('OK');
  await send('NONE');
  assert.equal(inputs.length, 3);
  await send('Ask Pet?', { note: 'Hi', question: 'Pet?' });
  assert.match((await send('NONE')).replies[0].text, /for anyone/);
  assert.equal(inputs.length, 4);
});

test('draft expiry slides with sender activity, discard and CANCEL remove drafts', async t => {
  const { send, inputs } = agentFixture(t);
  await send('A message', { note: 'A message' });
  await send('chat', { action: 'other' }, alice, now + 1_799_999);
  await send('another', {}, alice, now + 3_599_998);
  assert.equal(inputs.at(-1)!.draft.note, 'A message');
  await send('after expiry', { note: 'next' }, alice, now + 5_399_998);
  assert.equal(inputs.at(-1)!.draft.note, null);
  assert.deepEqual((await send('never mind', { action: 'discard', reply: '' }, alice, now + 5_400_000)).replies, []);
  await send('new gift', { note: 'next' }, alice, now + 5_400_001);
  assert.deepEqual(inputs.at(-1)!.messages, []);
  await send('CANCEL AAAA', {}, alice, now + 5_400_002);
  await send('incomplete', { action: 'wrap' }, alice, now + 5_400_003);
  assert.equal(inputs.at(-1)!.draft.note, null);
  assert.deepEqual(inputs.at(-1)!.messages, []);
});

test('agent timeout aborts at six seconds, falls back without another model call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = new MemoryStore();
  t.after(() => store.close());
  let signal: AbortSignal | undefined;
  let calls = 0;
  const drops = store.enableDrops({ ...config, agent: async (_, s) => {
    signal = s;
    calls++;
    return new Promise(() => {});
  } });
  const e = event('A gift, only if she knows our pet', alice, now);
  const pending = drops.prepare(e, now);
  t.mock.timers.tick(5999);
  assert.equal(signal?.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(drops.run(e, now, await pending).replies[0].text, prompt);
  assert.equal(signal?.aborted, true);
  assert.equal(calls, 1);
  assert.match((await agentFixture(t).send('Ordinary note', new Error())).replies[0].text, /for anyone/);
});

test('sender can set a wrong-answer line; it never carries the answer', async t => {
  const { send, drops } = agentFixture(t);
  const leak = await send('Keep hi, ask Pet? Pip. If wrong say "nope, not Pip"',
    { action: 'wrap', note: 'hi', question: 'Pet?', answers: ['Pip'], wrong_reply: 'nope, not Pip' });
  assert.equal(drops.counts().kept, 0);
  assert.doesNotMatch(leak.replies[0].text, /Wrapped/);
  const gift = await send('Keep hi, ask Pet? Pip. If wrong say "Cold! Think fluffy"',
    { action: 'wrap', note: 'hi', question: 'Pet?', answers: ['Pip'], wrong_reply: 'Cold! Think fluffy' });
  assert.match(gift.replies[0].text, /If wrong: “Cold! Think fluffy”/);
  assert.doesNotMatch(gift.replies[0].publicText, /fluffy/);
  const open = (text: string) => { const e = event(text, bob, now); return drops.run(e, now).replies; };
  open('OPEN ' + code(gift.replies[0].text));
  const wrong = open('Rex');
  assert.deepEqual(wrong.map(r => r.text), ['Cold! Think fluffy\n2 tries left.']);
  assert.deepEqual(wrong.map(r => r.publicText), ['[hint]\n2 tries left.']);
  assert.match(open('pip').map(r => r.text).join(' '), /hi/);
});

test('agent wraps a finished gift at once, without asking who it is from', async t => {
  const { send, drops, inputs } = agentFixture(t);
  const wrapped = await send('Keep hi, ask Pet? Pip', { action: 'wrap', note: 'hi', question: 'Pet?', answers: ['Pip'] });
  assert.match(wrapped.replies[0].text, /^Wrapped as \w{4} 🎁 Opens once for “Pet\?” \(answer: Pip\)\. Expires/);
  assert.equal(drops.counts().kept, 1);
  assert.deepEqual(Object.keys(inputs[0].draft).sort(), ['answers', 'fail_photo', 'fail_text', 'note', 'open_after', 'photo', 'question', 'to', 'tries', 'wrong_reply']);
});

test('sender sets a line and a photo for a recipient who uses up every try', async t => {
  const { send, drops } = agentFixture(t);
  await send('send this if they fail', { photo_is: 'fail', reply: 'Saved for a miss.' }, alice, now, true);
  const wrapped = await send('Keep hi, ask Pet? Pip, 2 tries, if they fail say Too bad', { action: 'wrap', note: 'hi', question: 'Pet?', answers: ['Pip'], tries: 2, fail_text: 'Too bad' });
  assert.match(wrapped.replies[0].text, /After the last try: “Too bad” After the last try: a photo\. Tries: 2\. /);
  assert.doesNotMatch(wrapped.replies[0].publicText, /Too bad/);
  assert.doesNotMatch(wrapped.replies[0].text, /Inside: /);
  const gift = code(wrapped.replies[0].text);
  await send('UNWRAP ' + gift, {}, bob);
  await send('Rex', {}, bob);
  const failed = await send('Max', {}, bob);
  assert.deepEqual(failed.replies.map(r => r.text), ['Too bad', '[photo]', 'Locked. Ask the person who sent it to text UNLOCK ' + gift + '.']);
  assert.deepEqual(failed.replies[1].action, { kind: 'dropPhoto', fail: gift });
  assert.deepEqual(drops.failPhoto(gift), firstPhoto);
  assert.equal(failed.releaseId, undefined);
  // A fail photo alone is not a gift, and failure handling needs a question.
  const lone = await send('send this if they fail', { action: 'wrap', photo_is: 'fail' }, carol, now, true);
  assert.doesNotMatch(lone.replies[0].text, /^Wrapped/);
});

test('a number sent after wrapping texts that gift to a known recipient and never becomes a note', async t => {
  const { send, drops, inputs } = agentFixture(t);
  await send('hello', { action: 'other', reply: 'hi' }, bob);
  const wrapped = await send('Keep hi, ask Pet? Pip', { action: 'wrap', note: 'hi', question: 'Pet?', answers: ['Pip'] });
  assert.match(wrapped.replies[0].text, /send me their number/);
  const code = /Wrapped as (\w{4})/.exec(wrapped.replies[0].text)![1];
  const asked = inputs.length;
  const stranger = await send('send it to +1 202 555 0199');
  assert.equal(inputs.length, asked);
  assert.equal(stranger.direct, undefined);
  assert.match(stranger.replies[0].text, /hasn't texted Postern/);
  const later = await send('네가 보내줘 ' + bob);
  assert.equal(inputs.length, asked);
  assert.equal(later.direct?.to, bob);
  assert.equal(later.direct?.code, code);
  assert.match(later.direct!.success.text, new RegExp('texted gift ' + code));
  assert.doesNotMatch(later.direct!.success.publicText, new RegExp(code));
  assert.equal(drops.counts().kept, 1);
  const again = await send(bob, { action: 'wrap', note: bob });
  assert.equal(drops.counts().kept, 1);
  assert.doesNotMatch(again.replies[0].text, /Wrapped/);
});

test('model calls stop at the per-sender and daily caps and the labeled parser still wraps', async t => {
  const store = new MemoryStore();
  t.after(() => store.close());
  let calls = 0;
  const drops = store.enableDrops({ ...config, agentCaps: { sender: 2, all: 3 }, agent: async () => {
    calls++;
    return { ...proposal, action: 'other', reply: 'hi' };
  } });
  const say = async (text: string, who: string) => { const e = event(text, who, now); return drops.run(e, now, await drops.prepare(e, now)); };
  for (let i = 0; i < 4; i++) await say('hello there', alice);
  assert.equal(calls, 2);
  await say('hello there', bob);
  await say('hello there', carol);
  assert.equal(calls, 3);
  const labeled = await say('Keep: hi Ask: Pet? Answer: Pip From: Al', alice);
  assert.match(labeled.replies[0].text, /^Wrapped as/);
  assert.equal(calls, 3);
});

test('sender sets the number of tries and hears how it went', async t => {
  const notices: string[] = [];
  const store = new MemoryStore();
  t.after(() => store.close());
  let response: unknown;
  const drops = store.enableDrops({ ...config, agent: async () => response });
  const say = async (text: string, who: string, patch?: object) => {
    response = { ...proposal, ...patch };
    const e = event(text, who, now);
    return drops.run(e, now, await drops.prepare(e, now));
  };
  const one = await say('Keep hi, ask Pet? Pip, one chance only', alice,
    { action: 'wrap', note: 'hi', question: 'Pet?', answers: ['Pip'], tries: 1 });
  assert.match(one.replies[0].text, /Tries: 1\. /);
  const code = /Wrapped as (\w{4})/.exec(one.replies[0].text)![1];
  assert.match((await say('UNWRAP ' + code, bob)).replies.at(-1)!.text, /You have 1 try\./);
  const miss = await say('Rex', bob);
  assert.match(miss.replies.at(-1)!.text, /^Locked/);
  assert.match((await say('UNWRAP ' + code, bob)).replies[0].text, /^Locked/);
  const five = await say('Keep yo, ask Cat? Momo, five tries', alice,
    { action: 'wrap', note: 'yo', question: 'Cat?', answers: ['Momo'], tries: 5 });
  const second = /Wrapped as (\w{4})/.exec(five.replies[0].text)![1];
  await say('UNWRAP ' + second, carol);
  assert.match((await say('Rex', carol)).replies[0].text, /^Not quite\. 4 tries left\.$/);
  assert.match((await say('Pip', carol)).replies[0].text, /3 tries left/);
  assert.match((await say('momo', carol)).replies.map(r => r.text).join('\n'), /Here it is:\nyo/);
  assert.equal(await say('x', alice, { tries: 11, note: 'n' }).then(r => /Wrapped/.test(r.replies[0].text)), false);
  void notices;
});

test('noise gets the how-to once, then a reminder; five in a row lock the agent for a day and START does not lift it', async t => {
  const { send, inputs } = agentFixture(t);
  const first = await send('hi', { action: 'other', reply: '' });
  assert.match(first.replies[0].text, /^Postern wraps a note or photo/);
  const second = await send('what is the capital of France?', { action: 'other', reply: '', offtopic: true });
  assert.equal(second.replies[0].text, 'I only wrap gifts 🎁 Text me what goes inside: a note, a photo, or both.');
  const about = await send('can I add a photo?', { action: 'other', reply: 'Yes, send it here.' });
  assert.equal(about.replies[0].text, 'Yes, send it here.');
  await send('wrap hi', { action: 'update', note: 'hi', reply: 'What question should open it?' });
  for (const text of ['lol', 'asdf', 'zzz', 'qwer']) {
    assert.match((await send(text, { action: 'update', reply: 'What question?', offtopic: true })).replies[0].text, /^I only wrap gifts 🎁/);
  }
  const fifth = await send('haha', { action: 'update', reply: 'What question?', offtopic: true });
  assert.match(fifth.replies[0].text, /until this time tomorrow/);
  const asked = inputs.length;
  assert.equal((await send('and another')).replies.length, 0);
  assert.match((await send('START')).replies[0].text, /until this time tomorrow/);
  assert.equal((await send('hello', {}, alice, now + 23 * 3_600_000)).replies.length, 0);
  assert.equal(inputs.length, asked);
  const gift = await send('hi Ask: Pet? Answer: Pip');
  assert.match(gift.replies.at(-1)!.text + gift.replies[0].text, /Wrapped as|From/);
  await send('x'.repeat(1001), {}, bob);
  assert.equal(inputs.length, asked);
  const later = await send('wrap hi', { action: 'update', note: 'hi', reply: 'What question should open it?' }, alice, now + 25 * 3_600_000);
  assert.equal(later.replies[0].text, 'What question should open it?');
});

test('twelve texts in a row that move no gift forward lock the agent even when none is marked noise', async t => {
  const { send } = agentFixture(t);
  await send('wrap hi', { action: 'update', note: 'hi', reply: 'What question should open it?' });
  for (let i = 0; i < 11; i++) assert.equal((await send('hmm ' + i, { action: 'update', reply: 'Take your time.' })).replies[0].text, 'Take your time.');
  assert.match((await send('hmm 11', { action: 'update', reply: 'Take your time.' })).replies[0].text, /until this time tomorrow/);
});

test('a question over 200 characters is not accepted', async t => {
  const { send, drops } = agentFixture(t);
  const long = 'q'.repeat(201) + '?';
  await send('hi ' + long + ' Pip', { action: 'wrap', note: 'hi', question: long, answers: ['Pip'] });
  await send('hi Ask: ' + long + ' Answer: Pip', { action: 'other', reply: '' });
  assert.equal(drops.counts().kept, 0);
});

test('XMAS opens for anyone, again and again, with a hint on a wrong answer', t => {
  const { store, send, drops } = fixture();
  t.after(() => store.close());
  for (const who of [alice, bob, alice]) {
    const arrival = send('UNWRAP XMAS', who);
    assert.match(arrival[1], /^Postern wrapped a gift for you 🎁\nAnswer to unwrap it: “Which colour pushed red and green aside on Christmas feeds this year\?” You have 3 tries\.$/);
    assert.equal(send('gold', who)[0], 'Not quite. Hint: it rhymes with “think”.\n2 tries left.');
    assert.deepEqual(send('Pink', who), ['Right answer 🎉', 'Here it is:\nPink. Merry Pinkmas 🎀', '[[img:/img/xmas.jpg]]']);
  }
  assert.equal(drops.counts().promoOpened, 3);
  assert.equal(drops.counts().opened, 0);
  assert.equal(drops.claim('XMAS', now + 400 * 86_400_000), 'live');
  send('xmas', bob);
  send('a', bob); send('b', bob);
  assert.deepEqual(send('c', bob), ['Here it is:\nPink. Merry Pinkmas 🎀', '[[img:/img/xmas.jpg]]']);
  assert.match(send('UNWRAP XMAS', bob)[1], /You have 3 tries/);
});

test('yes-words can be answers and open a waiting gift even with a direct invitation outstanding', async t => {
  const { send, drops } = agentFixture(t);
  await send('hello', { action: 'other', reply: 'hi' }, bob);
  const first = await send('Keep: one To: ' + bob + ' Ask: Coming? Answer: 네 / OK', alice);
  drops.delivered(first.direct!);
  assert.match((await send('OK', {}, bob)).replies[1].text, /“Coming\?”/);
  const second = await send('Keep: two To: ' + bob + ' Ask: Other? Answer: Rex', alice);
  drops.delivered(second.direct!);
  const opened = await send('ok', {}, bob);
  assert.equal(opened.releaseId !== undefined, true);
  assert.match(opened.replies[1].text, /one/);
});

test('a Korean number can switch to English and back, and the choice outlives a restart', t => {
  const { store, send } = fixture();
  t.after(() => store.close());
  assert.deepEqual(send('English', korean), ['English from here on. Text 한국어 to switch back.']);
  assert.match(send('UNWRAP XMAS', korean)[1], /^Postern wrapped a gift for you 🎁\nAnswer to unwrap it: “Which colour/);
  assert.equal(send('gold', korean)[0], 'Not quite. Hint: it rhymes with “think”.\n2 tries left.');
  store.enableDrops(config);
  assert.deepEqual(send('pink', korean).slice(0, 2), ['Right answer 🎉', 'Here it is:\nPink. Merry Pinkmas 🎀']);
  assert.deepEqual(send('한국어', korean), ['이제 한국어로 답할게요. ENGLISH를 보내면 영어로 바뀌어요.']);
  assert.match(send('UNWRAP XMAS', korean)[1], /^Postern님이 선물을/);
  assert.match(send('영어', korean)[0], /^English from here on/);
});

test('a labelled answer that runs on into another sentence goes to the agent', async t => {
  const { send, inputs } = agentFixture(t);
  const gift = await send('Wrap this for Mina: "Eve in Mangwon?" Ask: Where was our second date? Answer: Mangwon. If she misses, hint: starts with M',
    { action: 'wrap', note: 'Eve in Mangwon?', question: 'Where was our second date?', answers: ['Mangwon'], wrong_reply: 'Starts with M' });
  assert.equal(inputs.length, 1);
  assert.match(gift.replies[0].text, /\(answer: Mangwon\)/);
  assert.match(gift.replies[0].text, /Starts with M/);
});
