import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { copy } from '../src/copy.ts';
import { dailyNumber, dailyWord, summarizeDaily } from '../src/daily.ts';
import { bindDuelReceipt, duel } from '../src/duel.ts';
import type { Models } from '../src/duel.ts';
import { picturableWords } from '../src/picturable.ts';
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
    : { reply: word, answer: 'yes', action: 'reply', claimsPurchase: false, refused: false },
  review: async () => true,
  reviewDaily: async () => 'no'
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
  assert.deepEqual(Object.keys(categories), picturableWords);
  assert.deepEqual(Object.keys(glosses), picturableWords);
  assert.ok(new Set(Object.values(categories)).size <= 12);
});

test('review changes the answer, guesses fold, and practice stays separate', async t => {
  const { store, sender } = harness(t);
  const step = sender('ko');
  assert.deepEqual((await step('시작'))[0].split('\n').slice(2),
    [copy.ko.daily.category(categories[word]), copy.ko.left(5)]);
  assert.equal((await step('비가 오면 쓸 수 있나요?'))[0], `${copy.ko.daily.no}\n${copy.ko.left(4)}`);
  assert.equal((await step('giraffe'))[0].split('\n')[0], copy.en.daily.wrong);
  const [block, reveal] = await step(`…${glosses[word]}！`);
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
  assert.match((await loser('Can you quote tea for me?'))[0], /3 credits/);
  assert.match((await loser('Yes'))[0], /7 credits/);
  await loser('Does it live in water?');
  const loss = (await loser('Could it fly?'))[1];
  assert.match(loss, /X\/5\n⬜⬜⬜⬜⬜/);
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
    const [block] = await step(word.toUpperCase());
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
  await web('START');
  assert.match((await web(word))[0], /1\/5\n🟩/);
  assert.deepEqual(tester.store.dailyRecords(1), []);
});
