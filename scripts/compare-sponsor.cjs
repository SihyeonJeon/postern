const assert = require('node:assert/strict');
const { resolve } = require('node:path');

async function main() {
  process.env.NODE_ENV = 'production';
  process.env.LINQ_AGENT_BOT_NUMBERS = '+12025550100';
  process.env.ALLOWED_SENDERS = '';
  process.env.IGNORED_SENDERS = '';
  const example = process.argv[2] ?? '../../linq-tech/ai-agent-example';
  const { createWebhookHandler } = require(resolve(example, 'dist/webhook/handler.js'));
  const originalLog = console.log;
  const result = { acknowledgements: [], brainCalls: 0, peakSameChatActive: 0 };
  let active = 0;
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const handler = createWebhookHandler(async () => {
    result.brainCalls++;
    active++;
    result.peakSameChatActive = Math.max(result.peakSameChatActive, active);
    await blocked;
    active--;
  });
  const body = {
    event_type: 'message.received', event_id: 'event-1', webhook_version: '2025-01-01',
    created_at: '2026-12-12T00:00:00.000Z',
    data: {
      chat_id: 'direct', from: '+12025550101', recipient_phone: '+12025550100', is_from_me: false,
      service: 'iMessage', message: { id: 'first', parts: [{ type: 'text', value: 'START' }] }
    }
  };
  try {
    console.log = () => {};
    const invoke = headers => {
      const res = { status(code) { result.acknowledgements.push(code); return res; }, json() { return res; } };
      return handler({ body, headers }, res);
    };
    const calls = [invoke({}), invoke({}), invoke({ 'webhook-signature': 'v1,invalid' })];
    release();
    await Promise.all(calls);
  } finally {
    console.log = originalLog;
  }
  console.log(JSON.stringify(result));
  assert.deepEqual(result, { acknowledgements: [200, 200, 200], brainCalls: 3, peakSameChatActive: 3 });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
