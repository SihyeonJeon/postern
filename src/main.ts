import { senderAgent } from './models.ts';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { LinqClient } from './linq.ts';
import { MemoryStore, SQLiteStore } from './store.ts';
import { createApp } from './server.ts';
import type { Brain } from './types.ts';

process.umask(0o077);
const env = process.env;
const line = env.LINQ_NUMBER ?? '+12025550100';
if (env.LINQ_SEND_ENABLED === 'true' && (!env.LINQ_NUMBER || !env.STORE_PATH)) {
  throw new Error('Sending requires LINQ_NUMBER and STORE_PATH');
}
const module = env.BRAIN_MODULE ? await import(pathToFileURL(env.BRAIN_MODULE).href) : {};
const customBrain: Brain | undefined = module.brain;
if (env.BRAIN_MODULE && typeof customBrain !== 'function') throw new Error('Brain module must export brain');
const client = env.LINQ_API_TOKEN ? new LinqClient(env.LINQ_API_TOKEN, line) : undefined;
if (client && env.LINQ_SHARE_CARD === 'true') client.shareCard = true;
if (client && env.LINQ_CHAT_BACKGROUND) client.paint(env.LINQ_CHAT_BACKGROUND, env.STORE_PATH ? env.STORE_PATH + '.backgrounds.json' : undefined);
const store = env.STORE_PATH ? new SQLiteStore(env.STORE_PATH) : new MemoryStore();
const dailyKey = env.DUEL_DAILY_KEY;
if (!customBrain && (env.NODE_ENV === 'production' || env.STORE_PATH || env.LINQ_SEND_ENABLED === 'true') && !dailyKey) {
  throw new Error('DUEL_DAILY_KEY is required');
}
const lineEnd = env.DROP_LINE_END === undefined ? undefined : Date.parse(env.DROP_LINE_END);
if (lineEnd !== undefined && (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(env.DROP_LINE_END!) ||
    !Number.isFinite(lineEnd))) throw new Error('Invalid DROP_LINE_END');
const url = env.DUEL_PUBLIC_URL ? new URL(env.DUEL_PUBLIC_URL) : undefined;
if (url && (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)) {
  throw new Error('DUEL_PUBLIC_URL must be an HTTPS origin');
}
if (!customBrain && env.LINQ_SEND_ENABLED === 'true' && !url) throw new Error('DUEL_PUBLIC_URL is required');
if (!customBrain) store.enableDrops({ key: dailyKey ?? randomBytes(32).toString('hex'), line, url: url?.origin, lineEnd,
  agent: senderAgent(env.OPENAI_API_KEY, 'gpt-6-luna') });
const { server, worker } = createApp({
  store, brain: customBrain, client, line, sendEnabled: env.LINQ_SEND_ENABLED === 'true',
  webSessionKey: env.DUEL_WEB_SESSION_KEY, webhookSecret: env.LINQ_WEBHOOK_SECRET, reorderMs: Number(env.REORDER_MS ?? 150)
});
server.listen(Number(env.PORT ?? 3000), env.HOST ?? '127.0.0.1', () => console.log('HTTP server listening'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(async () => {
    await worker.stop();
    store.close();
  }));
}
