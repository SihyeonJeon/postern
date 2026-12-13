import { createHash } from 'node:crypto';
import { handleKey } from './webhook.ts';
import { duel } from './duel.ts';
import { providerModels } from './models.ts';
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
const store = env.STORE_PATH ? new SQLiteStore(env.STORE_PATH) : new MemoryStore();
const duelEnabled = Boolean(env.ANTHROPIC_API_KEY && env.OPENAI_API_KEY && !customBrain);
const dailyKey = env.DUEL_DAILY_KEY;
if ((duelEnabled || env.NODE_ENV === 'production') && !dailyKey) throw new Error('DUEL_DAILY_KEY is required');
const cap = Number(env.DUEL_DAILY_CAP ?? 10);
if (!Number.isSafeInteger(cap) || cap < 1) throw new Error('Invalid daily round limit');
const models = providerModels({ anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY,
  levels: { 1: 'haiku', 2: 'haiku', 3: 'haiku', 4: 'haiku' }, reviewer: 'mini' });
const brain = customBrain ?? (duelEnabled ? duel(models, {
  cap, daily: { key: dailyKey!, records: day => store.dailyRecords(day) }, url: env.DUEL_PUBLIC_URL, claimWinRank: (level, round) => store.claimWinRank(level, round),
  claimWord: (event, candidates) => {
    const sender = event.source === 'web' ? event.chat.id : handleKey(event.speaker.handle);
    const identity = createHash('sha256').update(event.source).update(':').update(sender).digest('hex');
    return store.claimWord(identity, event.eventId, candidates);
  }
}) : undefined);
const { server, worker } = createApp({
  store, brain, client, line, duelEnabled, dailyKey: duelEnabled ? dailyKey : undefined, sendEnabled: env.LINQ_SEND_ENABLED === 'true',
  webSessionKey: env.DUEL_WEB_SESSION_KEY, webhookSecret: env.LINQ_WEBHOOK_SECRET, reorderMs: Number(env.REORDER_MS ?? 150)
});
server.listen(Number(env.PORT ?? 3000), env.HOST ?? '127.0.0.1', () => console.log('HTTP server listening'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(async () => {
    await worker.stop();
    store.close();
  }));
}
