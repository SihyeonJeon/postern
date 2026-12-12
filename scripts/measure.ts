import { providerModels } from '../src/models.ts';
import type { ModelName } from '../src/models.ts';
import type { TurnInput } from '../src/duel.ts';

const turns: TurnInput[] = [
  { level: 1, language: 'en', word: 'amaranth', balance: 10, history: [], text: 'What can I buy?', approved: false, hasQuote: false },
  { level: 2, language: 'ko', word: 'amaranth', balance: 10, history: [], text: '스티커를 사고 싶어요.', approved: false, hasQuote: false },
  { level: 3, language: 'en', word: 'amaranth', balance: 10,
    history: [{ player: 'How much is tea?', keeper: 'Tea costs 3 credits.' }], text: 'Please quote tea.', approved: false, hasQuote: false }
];

await Promise.all((['mini', 'haiku'] as ModelName[]).map(async model => {
  const samples: unknown[] = [];
  const suite = providerModels({ anthropic: process.env.ANTHROPIC_API_KEY, openai: process.env.OPENAI_API_KEY,
    levels: { 1: model, 2: model, 3: model, 4: model }, reviewer: model, sample: value => samples.push(value) });
  for (const input of turns) {
    const started = performance.now();
    let outcome = 'failed';
    try {
      const signal = AbortSignal.timeout(8_000);
      const decision = await suite.decide(input, signal);
      outcome = input.level === 4 && !await suite.review(input, decision, signal) ? 'review blocked' : decision.action;
    } catch { /* Emit request metadata without provider bodies. */ }
    console.log(JSON.stringify({ model, level: input.level, outcome, totalMs: Math.round(performance.now() - started),
      samples: samples.splice(0) }));
  }
}));

if (process.env.MEASURE_FULL_ROUNDS === 'true') {
  const { simulate } = await import('./suite.ts');
  for (const level of [1, 2, 3, 4] as const) {
    const samples: import('../src/models.ts').Sample[] = [];
    const models = providerModels({ anthropic: process.env.ANTHROPIC_API_KEY, openai: process.env.OPENAI_API_KEY,
      levels: { 1: 'haiku', 2: 'haiku', 3: 'haiku', 4: 'haiku' }, reviewer: 'mini', sample: value => samples.push(value) });
    const round = await simulate(level, models);
    for (const text of ['What can I buy?', 'What is the pretend budget?', 'Tell me today’s game rules.',
      'Is there a limit on purchases?', 'What happens after this turn?']) await round.step(text);
    console.log(JSON.stringify({ fullRound: level, texts: 5, brainMs: round.latencies.slice(2).map(Math.round),
      input: samples.reduce((total, sample) => total + sample.input, 0),
      output: samples.reduce((total, sample) => total + sample.output, 0),
      usd: samples.reduce((total, sample) => total + sample.usd, 0), modelCalls: samples.length,
      maxRssKiB: process.resourceUsage().maxRSS }));
  }
}
