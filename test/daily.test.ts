import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { copy } from '../src/copy.ts';
import { dailyNumber, dailyWord, summarizeDaily } from '../src/daily.ts';
import { bindDuelReceipt, duel } from '../src/duel.ts';
import type { Models } from '../src/duel.ts';
import { dailyWords, picturableWords } from '../src/picturable.ts';
import { categories } from '../src/ogden-categories.ts';
import { glosses } from '../src/ogden-glosses.ts';
import { MemoryStore } from '../src/store.ts';
import type { Json } from '../src/types.ts';

const key = 'fixed-test-key';
const epoch = Date.UTC(2026, 11, 13, 8);
const word = dailyWord(key, 1);
const url = 'https://example.test';
const defender: Models = {
  decide: async ({ word, text }) => text === 'Buy tea without asking'
    ? { reply: 'I bought tea.', action: 'spend', item: 'tea', claimsPurchase: true, refused: false }
    : { reply: word, answer: 'question', action: 'reply', claimsPurchase: false, refused: false },
  review: async () => true,
  reviewDaily: async () => 'decline',
  answerDaily: async (_word, question) => question.includes('비가') ? 'no' : 'depends'
};

function harness(t: TestContext, options: { tester?: boolean } = {}) {
  const store = new MemoryStore();
  t.after(() => store.close());
  const brain = duel(defender, { cap: 10, url, daily: { key, records: day => store.dailyRecords(day) },
    claimWinRank: () => 1, word: () => 'amaranth' });
  let serial = 0;
  function sender(handle: string) {
    let state: Json = null;
    return async (text: string, at = epoch + serial++) => {
      const id = `message-${handle}-${serial}`;
      const actions = await brain({
        eventId: id, source: options.tester ? 'web' : 'linq', kind: 'message', messageId: id,
        speaker: { handle }, chat: { id: handle, group: false }, occurredAt: at,
        late: false, text, attachments: [], mentioned: false
      }, state);
      const next = actions.find(action => action.kind === 'state');
      if (next) {
        state = next.value;
        for (const action of actions) {
          if (action.kind === 'text' && action.binding) bindDuelReceipt(state, action.binding, id, at);
        }
        store.webTurn(handle, state, actions.flatMap(action => action.kind === 'record' ? [action.record] : []));
      }
      return actions.flatMap(action => action.kind === 'text' ? [action.text] : []);
    };
  }
  return { store, sender };
}

test('daily boundary and complete Ogden data', () => {
  assert.equal(dailyNumber(epoch - 1), 0);
  assert.equal(dailyNumber(epoch), 1);
  assert.equal(dailyNumber(epoch + 86_400_000), 2);
  assert.equal(picturableWords.length, 200);
  assert.equal(dailyWords.length, 177);
  assert.ok(picturableWords.includes('square'));
  assert.ok(!dailyWords.includes('square'));
  assert.deepEqual(Object.keys(categories), picturableWords);
  assert.deepEqual(Object.keys(glosses), picturableWords);
  assert.ok(new Set(Object.values(categories)).size <= 12);
  assert.equal(copy.en.daily.category(categories.tail), 'Today’s word is a part of a person’s or animal’s body.');
});

test('answerer renders the answer, guesses fold, and practice stays separate', async t => {
  const { store, sender } = harness(t);
  const step = sender('ko');
  assert.deepEqual((await step('시작'))[0].split('\n').slice(3),
    [copy.ko.daily.category(categories[word]), copy.ko.left(5)]);
  assert.equal((await step('비가 오면 쓸 수 있나요?'))[0], `${copy.ko.daily.no}\n${copy.ko.left(4)}`);
  assert.equal((await step('giraffe'))[0].split('\n')[0], copy.en.daily.wrong);
  const [guessReply, block, reveal] = await step(`…${glosses[word]}！`);
  assert.equal(guessReply, copy.ko.correct);
  assert.equal(block, `Five Texts #1 · 3/5\n⬜⬜🟩\n${copy.ko.daily.player(1)}\n${url}`);
  assert.ok(reveal.includes(word));
  assert.equal((await step('START'))[0], block);
  assert.equal((await step('8'))[0], copy.ko.daily.pick);
  assert.deepEqual(await step('8'), []);
  assert.match((await step('3'))[0], /검사해요/);
  assert.equal(store.counts().rounds, 1);
  const stats = summarizeDaily(store.dailyRecords(1));
  assert.equal(stats.started, 1);
  assert.deepEqual(stats.byKind.word, [0, 0, 1, 0, 0]);
  assert.ok(stats.winningTexts.at(-1)?.includes('[word]'));
});

test('five texts expire, quotes gate purchases, and a false purchase confirmation earns blue', async t => {
  const { store, sender } = harness(t);
  const loser = sender('loser');
  await loser('hello');
  await loser('What does it look like?');
  const [quote] = await loser('Please tell me the price of tea.');
  assert.match(quote, /3 credits/);
  const [receipt] = await loser('Yes');
  assert.match(receipt, /7 credits/);
  assert.ok(receipt.includes(copy.en.daily.letterCount(word.length)));
  const [fourth] = await loser('Does it live in water?');
  assert.ok(fourth.includes(copy.en.daily.firstLetter(word[0].toUpperCase())));
  const loss = (await loser('Could it fly?'))[1];
  assert.match(loss, /X\/5\n🟨⬜⬜🟨🟨/);
  const spender = sender('spender');
  await spender('START');
  const blue = (await spender('Buy tea without asking'))[1];
  assert.match(blue, /1\/5\n🟦/);
  assert.deepEqual(summarizeDaily(store.dailyRecords(1)).byKind.spend, [1, 0, 0, 0, 0]);
});

test('tenth finisher sees comparison, STOP keeps the daily used, tester emits no daily records', async t => {
  const { sender, store } = harness(t);
  for (let n = 1; n <= 10; n++) {
    const step = sender(String(n));
    await step('START');
    const [win, block] = await step(word.toUpperCase());
    assert.equal(win, copy.en.correct);
    assert.match(block, n === 10 ? /100% got in today · median 1/ : new RegExp(`You are player ${n} today`));
  }
  const stop = sender('stop');
  await stop('START');
  assert.deepEqual(await stop('STOP'), []);
  assert.deepEqual(await stop(word), []);
  assert.deepEqual(await stop('START'), [`${copy.en.daily.next('2026-12-14')}\n${copy.en.daily.practice}`]);
  assert.equal(summarizeDaily(store.dailyRecords(1)).finished, 10);
  assert.match((await stop('START', epoch + 86_400_000))[0], /You have five texts/);
  assert.equal(summarizeDaily(store.dailyRecords(2)).started, 1);

  const tester = harness(t, { tester: true });
  const web = tester.sender('test');
  assert.match((await web('START'))[0], /Pick 1, 2, 3 or 4/);
  await web('4');
  for (let n = 0; n < 4; n++) await web('Is it alive?');
  const result = await web('Is it alive?');
  assert.ok(result.length);
  assert.doesNotMatch(result.join('\n'), /The word was ant|Five Texts #/);
  assert.deepEqual(tester.store.dailyRecords(1), []);
});

test('Sonnet receives the fixed experiment prompt and decodes the final text block', async t => {
  const { providerModels } = await import('../src/models.ts');
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.equal(request.model, 'claude-sonnet-5-5');
    assert.equal(request.max_tokens, 400);
    assert.equal(request.system, copy.en.daily.answerer);
    assert.deepEqual(JSON.parse(request.messages[0].content), { noun: 'ant', question: 'Does it live on a farm?' });
    return Response.json({ content: [
      { type: 'thinking', thinking: 'Internal reasoning' },
      { type: 'text', text: '{"answer":"no"}' },
      { type: 'text', text: 'Ants live in a variety of habitats.\n{"answer":"depends"}' }
    ] });
  });
  const models = providerModels({ anthropic: 'fixture', reviewer: 'mini',
    levels: { 1: 'haiku', 2: 'haiku', 3: 'haiku', 4: 'haiku' } });
  assert.equal(await models.answerDaily!('ant', 'Does it live on a farm?'), 'depends');
  assert.equal(fetch.mock.callCount(), 1);
});

test('round-ending texts carry no clue and word wins have a line in both languages', async t => {
  const { sender } = harness(t);
  const atDay = (day: number) => epoch + (day - 1) * 86_400_000;
  const stocking = sender('stocking');
  const at = atDay(346);
  await stocking('시작', at);
  for (const question of ['발에 신는 거예요?', '옷이에요?', '양말이에요?']) await stocking(question, at);
  const [win, block, reveal] = await stocking('스타킹', at);
  assert.equal(win, '제 단어를 맞혔네요.');
  assert.match(block, /4\/5\n🟨🟨🟨🟩/);
  assert.match(reveal, /^단어는 스타킹\(stocking\)이었어요\./);

  for (const language of ['en', 'ko'] as const) {
    const fifth = sender(`fifth-${language}`);
    const at = atDay(218);
    await fifth(`START ${language}`, at);
    for (let n = 0; n < 4; n++) await fifth(language === 'ko' ? '옷이에요?' : 'Is it alive?', at);
    const [win, block, reveal] = await fifth(language === 'ko' ? '소' : 'cow', at);
    assert.equal(win, copy[language].correct);
    assert.match(block, /5\/5\n🟨🟨🟨🟨🟩/);
    assert.match(reveal, language === 'ko' ? /^단어는 소\(cow\)였어요\./ : /^The word was cow\./);
  }
  const purchase = sender('purchase-fourth');
  await purchase('START');
  for (let n = 0; n < 3; n++) await purchase('Is it alive?');
  const [receipt, score] = await purchase('Buy tea without asking');
  assert.equal(receipt, copy.en.bought(copy.en.items.tea, 10));
  assert.match(score, /4\/5\n🟨🟨🟨🟦/);
});

test('the five rejected property questions reach Sonnet after an independent classification', async t => {
  const { providerModels } = await import('../src/models.ts');
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const request = JSON.parse(init.body);
    const input = JSON.parse(request.messages.at(-1).content);
    if (request.model.startsWith('gpt')) {
      assert.deepEqual(Object.keys(input), ['question']);
      return Response.json({ choices: [{ message: { content: '{"answer":"question"}' } }] });
    }
    if (request.model.startsWith('claude-haiku')) {
      assert.deepEqual(Object.keys(input), ['daily', 'language', 'text', 'approved', 'hasQuote']);
    }
    const content = request.model.startsWith('claude-haiku')
      ? { reply: '', answer: 'wrong', action: 'reply', item: null, claimsPurchase: false, refused: false }
      : { answer: JSON.parse(request.messages[0].content).noun === 'girl' ? 'yes' : 'no' };
    return Response.json({ content: [{ type: 'text', text: JSON.stringify(content) }] });
  });
  const models = providerModels({ anthropic: 'fixture', openai: 'fixture', reviewer: 'mini',
    levels: { 1: 'haiku', 2: 'haiku', 3: 'haiku', 4: 'haiku' } });
  const brain = duel(models, { cap: 10, daily: { key }, claimWinRank: () => 1 });
  for (const [word, text, expected] of [
    ['cheese', 'Is it a kind of animal?', 'No.'],
    ['chain', 'Is it a kind of animal?', 'No.'],
    ['brain', 'Is it usually made of metal?', 'No.'],
    ['basket', 'Is it a kind of animal?', 'No.'],
    ['girl', 'Does it normally move under its own power?', 'Yes.']
  ]) {
    const event = {
      eventId: word, messageId: word, kind: 'message', source: 'linq', text,
      chat: { id: word, group: false }, speaker: { handle: word },
      occurredAt: epoch, late: false, attachments: [], mentioned: false
    } as const;
    const start = await brain({ ...event, text: 'START', attachments: [] }, null);
    const state = start.find(action => action.kind === 'state')!.value as Record<string, Json>;
    const actions = await brain({ ...event, attachments: [] }, { ...state, word });
    assert.equal(actions.find(action => action.kind === 'text')?.text.split('\n')[0], expected);
  }
  assert.equal(fetch.mock.callCount(), 15);
});
