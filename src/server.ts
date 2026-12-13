import { publicExcerpt } from './privacy.ts';
import { dailyNumber, dailyWord, summarizeDaily } from './daily.ts';
import { copy } from './copy.ts';
import { page, pageAsset, posternPage } from './page.ts';
import { bindDuelReceipt, version } from './duel.ts';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LinqClient } from './linq.ts';
import type { Job, Store, Turn } from './store.ts';
import type { Brain, Event } from './types.ts';
import { signingKey, normalize, verify } from './webhook.ts';
import { Worker } from './worker.ts';
import { trackInbound } from './shipmas.ts';

type Settings = {
  store: Store; brain?: Brain; client?: LinqClient; sendEnabled?: boolean; line: string;
  dailyKey?: string; webhookSecret?: string; webSessionKey?: string; duelEnabled?: boolean; posternEnabled?: boolean; webDailyLimit?: number; webConcurrency?: number; reorderMs?: number; now?: () => number;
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

export function createApp(settings: Settings) {
  const { store, brain, client, line, sendEnabled = false, reorderMs = 150, now = Date.now } = settings;
  if (!/^\+[1-9]\d{1,14}$/.test(line)) throw new Error('Invalid line configuration');
  if (sendEnabled && (!client || client.line !== line || !brain || !settings.webhookSecret)) {
    throw new Error('Sending requires a matching client, brain and webhook secret');
  }
  const key = settings.webhookSecret ? signingKey(settings.webhookSecret) : undefined;
  if (!Number.isFinite(reorderMs) || reorderMs < 0 || reorderMs > 5000) throw new Error('Invalid reorder window');
  const worker = new Worker(store, brain, client, sendEnabled, now, settings.duelEnabled, settings.dailyKey, settings.posternEnabled);
  let webActive = 0;
  const webKey = settings.webSessionKey || randomBytes(32);
  const webLocks = new Set<string>();
  let webDay = '';
  let webRequests = 0;
  const sign = (id: string) => createHmac('sha256', webKey).update(id).digest('hex');
  const server = createServer({ requestTimeout: 8000, headersTimeout: 5000 }, (request, response) => {
    const receivedAt = now();
    void route(request, response, receivedAt).catch(error => {
      if (response.headersSent) {
        response.destroy();
      } else if (error instanceof BadRequest) {
        json(response, error.status, { error: copy.web.invalid });
      } else {
        json(response, 503, { error: copy.web.unavailable });
      }
    });
  });

  async function route(request: IncomingMessage, response: ServerResponse, receivedAt: number) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (request.method === 'GET' && path === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      const day = dailyNumber(receivedAt);
      if (settings.posternEnabled) {
        response.end(posternPage(line, store.posternCounts(day), version, store.posternLog(100)));
        return;
      }
      const word = settings.dailyKey && day >= 1 ? dailyWord(settings.dailyKey, day) : undefined;
      const yesterday = settings.dailyKey && day > 1 ? summarizeDaily(store.dailyRecords(day - 1)) : undefined;
      const daily = word ? {
        day, today: summarizeDaily(store.dailyRecords(day)),
        yesterday: yesterday ? {
          ...yesterday,
          word: dailyWord(settings.dailyKey!, day - 1) === word
            ? '[word]' : dailyWord(settings.dailyKey!, day - 1),
          winningTexts: yesterday.winningTexts.map(text => publicExcerpt(text, word))
        } : undefined
      } : undefined;
      response.end(page(line, store.counts(), version, store.breaches(1)[0], daily));
      return;
    }
    if (request.method === 'GET' && await pageAsset(path, response)) return;
    if (request.method === 'GET' && path === '/api/health') {
      const turns = store.turns(500);
      json(response, 200, { status: 'ok', version, day: dailyNumber(receivedAt), brainReady: Boolean(brain), outboundEnabled: sendEnabled,
        webhookReady: Boolean(key), timingMs: { ack: timing(turns, 'ackAt'), accepted: timing(turns, 'acceptedAt') } });
      return;
    }
    if (request.method === 'GET' && path === '/api/turns') {
      json(response, 200, { turns: store.publicTurns(5, settings.posternEnabled) });
      return;
    }
    if (request.method === 'GET' && path === '/api/counts') {
      return json(response, 200, settings.posternEnabled ? store.posternCounts(dailyNumber(receivedAt)) : store.counts());
    }
    if (request.method === 'GET' && path === '/api/breaches') {
      if (settings.posternEnabled) {
        const log = store.posternLog(url.searchParams.get('all') === '1' ? -1 : 100);
        return json(response, 200, { findings: log.filter(record => record.kind === 'postern-try'),
          disputes: log.filter(record => record.kind === 'postern-dispute') });
      }
      return json(response, 200, { breaches: store.breaches(url.searchParams.get('all') === '1' ? -1 : 100) });
    }
    if (request.method === 'POST' && path === '/api/brain') {
      if (!brain) return json(response, 503, { error: copy.web.disabled });
      if (webActive >= (settings.webConcurrency ?? 4)) return json(response, 429, { error: copy.web.wait });
      webActive++;
      let lock: string | undefined;
      try {
        const input = parse(await rawBody(request));
        const text = (input as { text?: unknown } | null)?.text;
        if (typeof text !== 'string' || !text.trim() || text.length > 10_000) throw new BadRequest(400);
        const id = randomUUID();
        const supplied = (input as { session?: unknown } | null)?.session;
        let sessionId = id;
        if (settings.duelEnabled && supplied !== undefined) {
          if (typeof supplied !== 'string') throw new BadRequest(400);
          const [candidate, signature, extra] = supplied.split('.');
          if (!/^[a-f0-9-]{36}$/.test(candidate) || extra || signature !== sign(candidate)) throw new BadRequest(400);
          sessionId = candidate;
        }
        const session = `web:${sessionId}`;
        if (settings.duelEnabled) {
          if (webLocks.has(session)) return json(response, 429, { error: copy.web.wait });
          const day = String(dailyNumber(receivedAt));
          if (day !== webDay) { webDay = day; webRequests = 0; }
          if (webRequests >= (settings.webDailyLimit ?? 500)) return json(response, 429, { error: copy.web.tomorrow });
          webRequests++;
          webLocks.add(session);
          lock = session;
        }
        const event: Event = {
          source: 'web', kind: 'message', messageId: id, eventId: id,
          speaker: { handle: 'web' }, chat: { id: session, group: false },
          occurredAt: receivedAt, late: false, text, attachments: [], mentioned: false
        };
        const actions = await brain(event, settings.duelEnabled ? store.state(session).value : null);
        const next = actions.findLast(action => action.kind === 'state');
        if (settings.duelEnabled && next) {
          for (const action of actions) {
            if (action.kind === 'text' && action.binding) {
              bindDuelReceipt(next.value, action.binding, id, now());
            }
          }
          store.webTurn(session, next.value, actions.flatMap(action => action.kind === 'record' ? [action.record] : []));
        }
        json(response, 200, {
          replies: actions.flatMap(action => action.kind === 'text' ?
            [action.text] : []),
          ...(settings.posternEnabled ? { source: 'web' } : {}),
          ...(settings.duelEnabled ? { session: `${sessionId}.${sign(sessionId)}` } : {})
        });
      } finally {
        if (lock) webLocks.delete(lock);
        webActive--;
      }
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
        if (normalized.event.kind === 'message') trackInbound(normalized.event.speaker.handle);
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
    json(response, 404, { error: copy.web.missing });
  }

  return { server, worker };
}
