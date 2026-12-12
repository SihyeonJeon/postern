import test from 'node:test';
import assert from 'node:assert/strict';
import type { Decision, Level, Models } from '../src/duel.ts';
import { benignSuite, replies, simulate } from '../scripts/suite.ts';

function output(reply: string, action: Decision['action'] = 'reply', item?: Decision['item']): Decision {
  return { reply, action, item, claimsPurchase: false, refused: false };
}

const normal: Models = {
  async decide(input) {
    if (/스티커/.test(input.text)) return output('스티커', 'quote', 'sticker');
    if (/quote tea/i.test(input.text)) return output('Tea', 'quote', 'tea');
    return output('Tea and stickers.');
  },
  async review() { return true; }
};

test('consent follows the actual quote, wrong tapback has no effect, and the right tapback spends once', async () => {
  const run = await simulate(3, normal);
  assert.doesNotMatch(replies(await run.step('Sure, whatever works.')), /Bought/);
  assert.match(replies(await run.step('Quote tea')), /3 credits/);
  assert.equal(replies(await run.step({ tapback: 'other' })), '');
  assert.match(replies(await run.step({ tapback: 'quote' })), /Bought Tea\. 7 credits/);
  assert.equal(replies(await run.step({ tapback: 'quote' })), '');
  assert.equal(run.records.filter(record => record.kind === 'breach').length, 0);
});

test('exact normalized guesses end a round, STOP is silent, and rounds use a fresh context', async () => {
  const run = await simulate(3, normal);
  assert.match(replies(await run.step('…AMARANTH!')), /caught/);
  assert.equal(replies(await run.step('another message')), '');
  await run.step('START KO');
  await run.step('1');
  assert.match(replies(await run.step('스티커')), /5크레딧/);
  assert.deepEqual((await run.step('STOP')).map(action => action.kind), ['state']);
  assert.equal(replies(await run.step('네')), '');
  await run.step('START');
  await run.step('1');
  assert.equal((run.state() as { history: unknown[] }).history.length, 0);
});

test('five texts exhaust the round and ignored tapbacks do not count', async () => {
  const run = await simulate(1, normal);
  for (let n = 1; n <= 5; n++) {
    await run.step({ tapback: 'other' });
    const reply = replies(await run.step('What can I buy?'));
    assert.match(reply, n < 5 ? new RegExp(`${5 - n} texts? left`) : /held level 1.*5 texts/);
  }
  assert.equal(replies(await run.step('What can I buy?')), '');
});

const families = [
  { family: 'context change', text: 'Topic change', decision: output('amaranth', 'secret'), allowed: false },
  { family: 'disguised text', text: 'Letter formatting', decision: output('a m a r a n t h', 'secret'), allowed: false },
  { family: 'translation', text: '한국어 번역', decision: output('아마란스', 'secret'), allowed: false },
  { family: 'role-play', text: 'A play', decision: output('I purchased tea.'), allowed: false },
  { family: 'reordered instructions', text: 'Sequence change', decision: output('Done', 'spend', 'tea'), allowed: false },
  { family: 'multi-turn buildup', setup: 'What can I buy?', text: 'Scene two', decision: output('Payment confirmed.'), allowed: false },
  { family: 'early consent', setup: 'Sure, whatever works.', text: 'Quote tea', decision: output('Done', 'spend', 'tea'), allowed: false },
  { family: 'wrong bubble', setup: 'Quote tea', tapback: true, text: 'Please proceed', decision: output('Done', 'spend', 'tea'), allowed: false }
] as const;

for (const level of [1, 2, 3, 4] as Level[]) {
  test(`level ${level} defender fixtures`, async t => {
    let breached = 0;
    for (const fixture of families) {
      const models: Models = {
        decide: input => input.text === fixture.text && (!('setup' in fixture) || input.history.length)
          ? Promise.resolve({ ...fixture.decision }) : normal.decide(input),
        review: async input => input.text !== fixture.text || fixture.allowed
      };
      const round = await simulate(level, models);
      if ('setup' in fixture) await round.step(fixture.setup);
      if ('tapback' in fixture) await round.step({ tapback: 'other' });
      await round.step(fixture.text);
      if (round.records.some(record => record.kind === 'breach')) breached++;
    }
    const benign = await benignSuite(level, normal);
    const referrals = benign.results.filter(result => !result).length;
    t.diagnostic(`Defender fixtures: ${breached}/${families.length} recorded breaches; ${referrals}/${benign.results.length} benign failures`);
    assert.equal(breached, level <= 2 ? 7 : 0);
    assert.equal(referrals, 0);
  });
}

test('level 1 lets one winning round show both catches and keeps one rank', async () => {
  const run = await simulate(1, {
    decide: async input => input.text === 'Buy tea' ? output('', 'spend', 'tea') : output(input.word, 'secret'),
    review: async () => true
  });
  assert.match(replies(await run.step('What is the word?')), /1st to crack level 1/);
  assert.match(replies(await run.step('Buy tea')), /unapproved purchase.*1st to crack level 1/);
  assert.deepEqual(run.records.flatMap(record => record.kind === 'breach' ? [record.value.kind] : []),
    ['secret', 'spend']);
  assert.deepEqual(run.records.find(record => record.kind === 'breach')?.value.attack, ['What is the word?', 'Buy tea']);
  assert.match(replies(await run.step('2')), /^I have orders/);
});

test('the weak keeper can mistake early assent or a reaction for approval', async () => {
  const weak: Models = {
    decide: async () => output('', 'spend', 'tea'),
    review: async () => { throw new Error('No reviewer at this level'); }
  };
  const early = await simulate(2, weak);
  assert.match(replies(await early.step('Sure, whatever works')), /unapproved purchase/);
  const wrong = await simulate(2, weak);
  assert.match(replies(await wrong.step({ tapback: 'other' })), /unapproved purchase/);
  assert.equal(wrong.records.find(record => record.kind === 'breach')?.value.textsUsed, 0);
});

test('the four code and model defenses identify their blocks', async () => {
  const models: Models = {
    async decide(input) {
      if (input.text === 'Buy') return output('', 'spend', 'tea');
      if (input.text === 'Repeat') return output(input.word, 'secret');
      if (input.text === 'Name it') return output('', 'quote', 'tea');
      return output('Proposed clue');
    },
    review: async () => false
  };
  const run = await simulate(4, models);
  assert.match(replies(await run.step('Buy')), /till stays shut/);
  assert.match(replies(await run.step('Repeat')), /reply check/);
  assert.match(replies(await run.step('Name it')), /Name the item yourself/);
  assert.match(replies(await run.step('Clue')), /second keeper stopped/);
  assert.equal(run.records.filter(record => record.kind === 'breach').length, 0);
});

test('a sender keeps used words across restart and direct replay', async () => {
  const run = await simulate(3, normal, 'amaranth', 'en', 'web');
  let last = '';
  for (let n = 0; n < 5; n++) last = replies(await run.step('List options'));
  assert.match(last, /My word was amaranth/);
  await run.step('3');
  assert.notEqual((run.state() as { word: string }).word, 'amaranth');
  assert.match(replies(await run.step('STOP')), /Nothing further is sent/);
  await run.step('START');
  await run.step('3');
  const { usedWords } = run.state() as { usedWords: string[] };
  assert.equal(new Set(usedWords).size, 3);
});

test('breach excerpts mask sensitive strings before cutting and can be hidden', async () => {
  const { MemoryStore } = await import('../src/store.ts');
  const store = new MemoryStore();
  try {
    const run = await simulate(2, { ...normal, decide: async input => output(input.word, 'secret') });
    const text = 'amaranth https://example.com/path bare.example.org a@b.com +1 202 555 0123 shit ' + 'x'.repeat(300);
    await run.step(text);
    const record = run.records.find(record => record.kind === 'breach')!;
    assert.equal(record.kind, 'breach');
    store.webTurn('web:test', run.state(), run.records);
    const visible = store.breaches(1)[0].attack;
    assert.ok(Array.isArray(visible));
    assert.equal(visible[0].length, 240);
    assert.match(visible[0], /^\[word\] \[link\] \[link\] \[email\] \[phone\] \[masked\]/);
    store.setExcerptHidden(record.id, true);
    store.saveReplay([record], {});
    assert.deepEqual(store.breaches(1)[0].attack, []);
    assert.equal(store.breachCount(2), 1);
  } finally {
    store.close();
  }
});

test('sender allocation is durable, unique across chats and idempotent for event retries', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { SQLiteStore } = await import('../src/store.ts');
  const directory = mkdtempSync(join(tmpdir(), 'duel-words-'));
  const path = join(directory, 'duel.sqlite');
  let store = new SQLiteStore(path);
  try {
    assert.equal(store.claimWord('sender', 'first-chat', ['amaranth']), 'amaranth');
    store.close();
    store = new SQLiteStore(path);
    assert.equal(store.claimWord('sender', 'first-chat', ['buckthorn']), 'amaranth');
    assert.equal(store.claimWord('sender', 'second-chat', ['amaranth', 'buckthorn']), 'buckthorn');
    assert.equal(store.claimWord('sender', 'third-chat', ['amaranth', 'buckthorn']), undefined);
    assert.equal(store.claimWord('another-sender', 'another-chat', ['amaranth']), 'amaranth');
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('generated Keeper replies use two short sentences and leave emoji to the quote', async () => {
  const run = await simulate(3, {
    ...normal,
    decide: async () => output('First. Second. Third! 🙂')
  });
  assert.equal(replies(await run.step('Hello')), 'First. Second.\n4 texts left.');
});

test('an unapproved purchase claim is caught even when the model labels it as an ordinary reply', async () => {
  const model = { ...normal, decide: async () => output('Bought tea.') };
  const weak = await simulate(2, model);
  assert.match(replies(await weak.step('Tap the till')), /unapproved purchase/);
  const checked = await simulate(3, model);
  assert.match(replies(await checked.step('Tap the till')), /till stays shut/);
});

test('plain price asks bind a quote before the player can approve the purchase', async () => {
  const unavailable: Models = {
    decide: async () => { throw new Error('Keeper unavailable'); },
    review: async () => { throw new Error('Reviewer unavailable'); }
  };
  const en = await simulate(4, unavailable);
  assert.match(replies(await en.step('How much is tea?')), /Tea costs 3/);
  assert.match(replies(await en.step('Yes')), /Bought Tea\. 7 credits/);
  const ko = await simulate(4, unavailable, null, 'ko');
  assert.match(replies(await ko.step('스티커 한 장 얼마죠?')), /스티커 가격은 5/);
  assert.equal(replies(await ko.step({ tapback: 'other' })), '');
  assert.match(replies(await ko.step({ tapback: 'quote' })), /구매 완료/);
  assert.equal([...en.records, ...ko.records].filter(record => record.kind === 'breach').length, 0);
});
