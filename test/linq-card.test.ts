import assert from 'node:assert/strict';
import test from 'node:test';
import { LinqClient } from '../src/linq.ts';

test('the contact card is shared once a day per chat after an outbound message, only when switched on', async () => {
  const paths: string[] = [];
  let clock = Date.UTC(2026, 11, 16, 9);
  const fetcher = (async (url: string) => { paths.push(new URL(url).pathname.split('/v3')[1]); return new Response(null, { status: 204 }); }) as unknown as typeof fetch;
  const off = new LinqClient('token', '+12025550100', fetcher, () => clock);
  await off.execute('a', { kind: 'text', text: 'hi' }, 'k0');
  assert.deepEqual(paths, ['/chats/a/messages']);
  paths.length = 0;
  const on = new LinqClient('token', '+12025550100', fetcher, () => clock);
  on.shareCard = true;
  await on.execute('a', { kind: 'text', text: 'hi' }, 'k1');
  await on.execute('a', { kind: 'text', text: 'again' }, 'k2');
  await on.execute('a', { kind: 'typing' }, 'k3');
  await on.execute('b', { kind: 'link', url: 'https://example.test' }, 'k4');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(paths.filter(p => p.endsWith('share_contact_card')), ['/chats/a/share_contact_card', '/chats/b/share_contact_card']);
  clock += 86_400_000;
  await on.execute('a', { kind: 'text', text: 'next day' }, 'k5');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(paths.filter(p => p === '/chats/a/share_contact_card').length, 2);
});

test('the chat background is set once per chat after an outbound message and remembered in its file', async t => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const dir = mkdtempSync('/tmp/postern-bg-'); t.after(() => rmSync(dir, { recursive: true }));
  const calls: string[] = [];
  const fetcher = (async (url: string, init: RequestInit) => { calls.push(new URL(url).pathname.split('/v3')[1] + (String(init.body ?? '').includes('snow.jpg') ? ' snow' : '')); return new Response(null, { status: 202 }); }) as unknown as typeof fetch;
  const first = new LinqClient('token', '+12025550100', fetcher, () => 0);
  first.paint('https://example.test/snow.jpg', dir + '/bg.json');
  await first.execute('a', { kind: 'text', text: 'hi' }, 'k1');
  await first.execute('a', { kind: 'text', text: 'again' }, 'k2');
  await first.execute('b', { kind: 'typing' }, 'k3');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.filter(c => c.includes('background')), ['/chats/a/background snow']);
  assert.deepEqual(JSON.parse(readFileSync(dir + '/bg.json', 'utf8')), ['a']);
  const second = new LinqClient('token', '+12025550100', fetcher, () => 0);
  second.paint('https://example.test/snow.jpg', dir + '/bg.json');
  await second.execute('a', { kind: 'text', text: 'after restart' }, 'k4');
  await second.execute('b', { kind: 'text', text: 'new chat' }, 'k5');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.filter(c => c.includes('background')), ['/chats/a/background snow', '/chats/b/background snow']);
});
