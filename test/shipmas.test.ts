import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trackInbound, trackShipmasUser } from '../src/shipmas.ts';

test('tracking sends a hashed sender only, and skips excluded senders', async () => {
  const calls: { url: string; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { body: string }) => { calls.push({ url: String(url), body: init.body }); return new Response('{}'); }) as typeof fetch;
  process.env.MS_INGEST_KEY = 'test-key';
  process.env.MS_EXCLUDE_SENDERS = '+15550100001';
  try {
    await trackShipmasUser('+15550100002');
    trackInbound('+15550100001');
    assert.equal(calls.length, 1);
    assert.match(JSON.parse(calls[0].body).hashed_person_id, /^u_[0-9a-f]{24}$/);
    assert.ok(!calls[0].body.includes('5550100002'));
    assert.equal(JSON.parse(calls[0].body).channel, 'linq');
  } finally {
    globalThis.fetch = original; delete process.env.MS_INGEST_KEY; delete process.env.MS_EXCLUDE_SENDERS;
  }
});
