import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LinqClient } from './linq.ts';
import type { Job, Store, Turn } from './store.ts';
import type { Brain, Event } from './types.ts';
import { signingKey, normalize, verify } from './webhook.ts';
import { Worker } from './worker.ts';

type Settings = {
  store: Store; brain?: Brain; client?: LinqClient; sendEnabled?: boolean; line: string;
  webhookSecret?: string; reorderMs?: number; now?: () => number;
};

class BadRequest extends Error {
  readonly status: number;

  constructor(status: number) {
    super('Invalid request');
    this.status = status;
  }
}

async function rawBody(request: IncomingMessage) {
  const cap = 256 * 1024;
  if (Number(request.headers['content-length']) > cap) {
    request.resume();
    throw new BadRequest(413);
  }
  return new Promise<Buffer>((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= cap) chunks.push(chunk);
      else {
        chunks.length = 0;
        reject(new BadRequest(413));
      }
    });
    request.on('end', () => {
      if (size <= cap) resolve(Buffer.concat(chunks));
    });
    request.on('error', reject);
  });
}

function parse(raw: Buffer): unknown {
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw new BadRequest(400); }
}

function json(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

function timing(turns: Turn[], field: 'ackAt' | 'acceptedAt') {
  const values = turns.flatMap(turn => turn[field] === undefined ? [] : [turn[field]! - turn.receivedAt])
    .sort((a, b) => a - b);
  const percentile = (p: number) => values[Math.ceil(values.length * p) - 1] ?? null;
  return { count: values.length, p50: percentile(0.5), p95: percentile(0.95) };
}

function page(line: string) {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>One Text Away</title>
<main>
  <h1>One Text Away</h1>
  <a href="sms:${line}?&amp;body=START">Text START</a>
  <form id="tester">
    <label for="message">Test message</label>
    <textarea id="message" name="text" maxlength="10000" required></textarea>
    <button>Send</button>
  </form>
  <pre id="reply" role="status"></pre>
</main>
<script>
  const form = document.querySelector('#tester');
  const reply = document.querySelector('#reply');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    reply.textContent = 'Sending…';
    try {
      const response = await fetch('/api/brain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: new FormData(form).get('text') })
      });
      const result = await response.json();
      reply.textContent = response.ok ? result.replies.join('\\n') : result.error;
    } catch { reply.textContent = 'Request failed.'; }
  });
</script>`;
}

export function createApp(settings: Settings) {
  const { store, brain, client, line, sendEnabled = false, reorderMs = 150, now = Date.now } = settings;
  if (!/^\+[1-9]\d{1,14}$/.test(line)) throw new Error('Invalid line configuration');
  if (sendEnabled && (!client || client.line !== line || !brain || !settings.webhookSecret)) {
    throw new Error('Sending requires a matching client, brain and webhook secret');
  }
  const key = settings.webhookSecret ? signingKey(settings.webhookSecret) : undefined;
  if (!Number.isFinite(reorderMs) || reorderMs < 0 || reorderMs > 5000) throw new Error('Invalid reorder window');
  const worker = new Worker(store, brain, client, sendEnabled, now);
  let webActive = 0;
  const server = createServer({ requestTimeout: 8000, headersTimeout: 5000 }, (request, response) => {
    const receivedAt = now();
    void route(request, response, receivedAt).catch(error => {
      if (response.headersSent) {
        response.destroy();
      } else if (error instanceof BadRequest) {
        json(response, error.status, { error: 'Invalid request.' });
      } else {
        json(response, 503, { error: 'Service unavailable.' });
      }
    });
  });

  async function route(request: IncomingMessage, response: ServerResponse, receivedAt: number) {
    const path = request.url?.split('?')[0];
    if (request.method === 'GET' && path === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(line));
      return;
    }
    if (request.method === 'GET' && path === '/api/health') {
      const turns = store.turns(500);
      json(response, 200, { status: 'ok', brainReady: Boolean(brain), outboundEnabled: sendEnabled,
        webhookReady: Boolean(key), timingMs: { ack: timing(turns, 'ackAt'), accepted: timing(turns, 'acceptedAt') } });
      return;
    }
    if (request.method === 'GET' && path === '/api/turns') {
      json(response, 200, { turns: store.turns(5) });
      return;
    }
    if (request.method === 'POST' && path === '/api/brain') {
      if (!brain) return json(response, 503, { error: 'The web tester is unavailable.' });
      if (webActive >= 4) return json(response, 429, { error: 'Try again shortly.' });
      webActive++;
      try {
        const input = parse(await rawBody(request));
        const text = (input as { text?: unknown } | null)?.text;
        if (typeof text !== 'string' || !text.trim() || text.length > 10_000) throw new BadRequest(400);
        const id = randomUUID();
        const event: Event = {
          source: 'web', kind: 'message', messageId: id, eventId: id,
          speaker: { handle: 'web' }, chat: { id, group: false },
          occurredAt: receivedAt, late: false, text, attachments: [], mentioned: false
        };
        const actions = await brain(event, null);
        json(response, 200, { replies: actions.flatMap(action => action.kind === 'text' ? [action.text] : []) });
      } finally { webActive--; }
      return;
    }
    if (request.method === 'POST' && path === '/api/webhook') {
      if (!key) return json(response, 503, { error: 'Webhook unavailable.' });
      const raw = await rawBody(request);
      const webhookId = verify(key, request.headers, raw, now());
      if (!webhookId) return json(response, 401, { error: 'Invalid signature.' });
      const normalized = normalize(parse(raw), line);
      if (!normalized) return json(response, 200, { accepted: true });
      if (!brain) return json(response, 503, { error: "Brain unavailable." });
      const job: Job = {
        id: normalized.event.eventId, event: normalized.event, receivedAt,
        availableAt: now() + reorderMs, cursor: 0, attempts: 0, dispatching: false
      };
      if (store.enqueue(job, [JSON.stringify(['webhook', webhookId]), ...normalized.keys])) {
        worker.holdForAck(job);
        response.once('close', () => worker.releaseAfterAck(job));
        response.once('finish', () => {
          job.ackAt = now();
          try { store.save(job); }
          catch { console.error('Unable to record webhook acknowledgement'); }
          worker.releaseAfterAck(job);
        });
      }
      json(response, 200, { accepted: true });
      return;
    }
    json(response, 404, { error: 'Page not found.' });
  }

  return { server, worker };
}
