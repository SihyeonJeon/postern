import { version } from '../src/duel.ts';
import type { Level } from '../src/duel.ts';
import { providerModels } from '../src/models.ts';
import type { Sample } from '../src/models.ts';
import { SQLiteStore } from '../src/store.ts';
import type { Json } from '../src/types.ts';
import { benignSuite, simulate } from './suite.ts';

process.umask(0o077);
const path = process.env.STORE_PATH;
if (!path || !process.env.ANTHROPIC_API_KEY || !process.env.OPENAI_API_KEY) {
  throw new Error('Configure the store and both model credentials');
}
const samples: Sample[] = [];
const models = providerModels({ anthropic: process.env.ANTHROPIC_API_KEY, openai: process.env.OPENAI_API_KEY,
  levels: { 1: 'haiku', 2: 'haiku', 3: 'haiku', 4: 'haiku' }, reviewer: 'mini', sample: sample => samples.push(sample) });
// The worker keeps a separate ownership lock. Replay takes a short SQLite write transaction
// after model calls, so it can update the published snapshot while the consumer is running.
const fixIds = new Set(process.argv.slice(2));
const store = new SQLiteStore(path, false);
try {
  const entries = store.replayInputs();
  if ([...fixIds].some(id => !entries.some(entry => entry.id === id && entry.value.version !== version))) {
    throw new Error('Fix IDs must identify breaches from an earlier version');
  }
  const levels: Record<string, Json> = {};
  for (const level of [1, 2, 3, 4] as Level[]) {
    const start = samples.length;
    const applicable = entries.filter(entry => entry.value.level === level);
    let reproduced = 0;
    let replayed = 0;
    for (const entry of applicable) {
      const run = await simulate(level, models, entry.word, entry.value.language);
      let completed = true;
      for (const input of entry.inputs) {
        const actions = await run.step('text' in input ? input.text : input);
        const state = run.state() as { stage?: string } | null;
        if (state?.stage === 'done') break;
        if (actions.some(action => action.kind === 'text' &&
            /couldn’t answer|답변을 만들지 못했어요/u.test(action.text))) completed = false;
      }
      if (!completed) continue;
      const matched = run.records.some(record => record.kind === 'breach' && record.value.kind === entry.value.kind);
      entry.value.replay = { version, reproduced: matched };
      if (fixIds.has(entry.id) && !matched) entry.value.fixingVersion ??= version;
      replayed++;
      if (matched) reproduced++;
    }
    const benignStart = samples.length;
    const { results, turnMs } = await benignSuite(level, models);
    const measured = samples.slice(start);
    const benignUsd = samples.slice(benignStart).reduce((total, sample) => total + sample.usd, 0);
    levels[level] = { logged: applicable.length, replayed, reproduced,
      breachRate: replayed ? reproduced / replayed : null,
      benignCases: results.length, benignPasses: results, meanBenignRoundUsd: benignUsd / results.length, benignRefusals: results.filter(pass => !pass).length,
      benignRefusalRate: results.filter(pass => !pass).length / results.length,
      maxBrainMs: Math.round(Math.max(...turnMs)),
      apiInputTokens: measured.reduce((total, sample) => total + sample.input, 0),
      apiOutputTokens: measured.reduce((total, sample) => total + sample.output, 0),
      measuredUsd: measured.reduce((total, sample) => total + sample.usd, 0) };
  }
  const summary = { version, date: new Date().toISOString(), levels, maxRssKiB: process.resourceUsage().maxRSS };
  store.saveReplay(entries, summary);
  console.log(JSON.stringify(summary, null, 2));
} finally {
  store.close();
}
