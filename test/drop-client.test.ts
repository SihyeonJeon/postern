import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('each tester pane scrolls its own final reply and recovers from a failed request', async () => {
  const scrolls: string[] = [];
  const requests: {text: string; session?: string}[] = [];
  const element = () => ({
    textContent: '', append() {},
    scrollIntoView({ block }: {block: string}) {
      assert.equal(block, 'nearest');
      scrolls.push(this.textContent);
    }
  });
  function pane() {
    const button = { disabled: false };
    const input = { value: '' };
    const thread = {
      lastElementChild: element(),
      append(_: unknown, pending: { replaceWith?: (...items: ReturnType<typeof element>[]) => void }) {
        pending.replaceWith = (...items) => { thread.lastElementChild = items.at(-1)!; };
      }
    };
    let submit: (event: {preventDefault(): void}) => Promise<void>;
    const form = {
      elements: { text: input }, parentElement: { querySelector: () => thread },
      querySelector: () => button, closest: () => true,
      addEventListener(_: string, handler: typeof submit) { submit = handler; }
    };
    return { form, input, button, send(text: string) { input.value = text; return submit({ preventDefault() {} }); } };
  }
  const left = pane(), right = pane();
  runInNewContext(readFileSync(new URL('../public/page.js', import.meta.url), 'utf8'), {
    navigator: { userAgent: 'desktop' }, setInterval() {},
    document: {
      createElement: element,
      querySelector: () => ({ textContent: JSON.stringify({ postern: true, failed: 'failure' }) }),
      querySelectorAll: () => [left.form, right.form]
    },
    fetch: async (_: string, init?: { body: string }) => {
      if (!init) return { ok: false };
      const request = JSON.parse(init.body);
      requests.push(request);
      if (request.text === 'fail') return { ok: false };
      return { ok: true, json: () => ({ session: request.session ?? request.text, replies: ['first', request.text] }) };
    }
  });
  await Promise.all([left.send('sender'), right.send('friend')]);
  await left.send('fail');
  assert.equal(left.button.disabled, false);
  assert.equal(left.input.value, 'fail');
  assert.equal(right.input.value, '');
  await right.send('answer');
  await left.send('retry');
  assert.deepEqual(requests.map(r => r.session), [undefined, undefined, 'sender', 'friend', 'sender']);
  assert.deepEqual(scrolls, ['sender', 'friend', 'failure', 'answer', 'retry']);
});

test('web image tokens render the four local illustrations with alt text', () => {
  const context = {
    document: {
      createElement: (tag: string) => ({ tag }),
      querySelector: () => ({ textContent: '{"claim":true}' })
    },
    testerReply: undefined as unknown as (text: string) => { tag: string; className: string; src: string; alt: string }
  };
  runInNewContext(readFileSync(new URL('../public/page.js', import.meta.url), 'utf8'), context);
  for (const [name, alt] of Object.entries({ arrived: 'A wrapped gift', unwrapped: 'An unwrapped gift',
    locked: 'A locked gift', opened: 'An opened gift' })) {
    const src = '/img/' + name + '.jpg';
    assert.deepEqual(context.testerReply('[[img:' + src + ']]'), { tag: 'img', className: 'msg-img them', src, alt });
  }
  assert.equal(context.testerReply('[[img:https://example.test/file]]').tag, 'div');
});
