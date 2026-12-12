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
const brain: Brain | undefined = module.brain;
if (env.BRAIN_MODULE && typeof brain !== 'function') throw new Error('Brain module must export brain');
const client = env.LINQ_API_TOKEN ? new LinqClient(env.LINQ_API_TOKEN, line) : undefined;
const store = env.STORE_PATH ? new SQLiteStore(env.STORE_PATH) : new MemoryStore();
const { server, worker } = createApp({
  store, brain, client, line, sendEnabled: env.LINQ_SEND_ENABLED === 'true',
  webhookSecret: env.LINQ_WEBHOOK_SECRET, reorderMs: Number(env.REORDER_MS ?? 150)
});
server.listen(Number(env.PORT ?? 3000), env.HOST ?? '127.0.0.1', () => console.log('HTTP server listening'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(async () => {
    await worker.stop();
    store.close();
  }));
}
