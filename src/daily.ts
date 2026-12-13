import { createHmac } from 'node:crypto';
import { dailyWords } from './picturable.ts';

const epoch = Date.UTC(2026, 11, 13, 8);
const dayMs = 86_400_000;

export const dailyNumber = (time: number) => Math.floor((time - epoch) / dayMs) + 1;
export const nextKeeper = (day: number) => new Date(epoch + day * dayMs).toISOString().slice(0, 10);

export function dailyWord(key: string, day: number, senderHash?: string, pool: readonly string[] = dailyWords) {
  const hash = createHmac('sha256', key).update(senderHash === undefined ? String(day) : JSON.stringify([day, senderHash])).digest('hex');
  return pool[Number(BigInt('0x' + hash) % BigInt(pool.length))];
}

export type Mark = '⬛' | '⬜' | '🟨' | '🟩' | '🟦';
export type DailyResult = { marks: Mark[]; kind: 'word' | 'spend' | 'loss'; winningTexts: string[] };
export type DailyRecord =
  | { kind: 'daily-start'; day: number; id: string; level: 0 }
  | { kind: 'daily-finish'; day: number; id: string; level: 0; result: DailyResult };

export function summarizeDaily(records: DailyRecord[]) {
  const started = records.filter(record => record.kind === 'daily-start').length;
  const finishes = records.flatMap(record => record.kind === 'daily-finish' ? [record.result] : []);
  const wins = finishes.filter(result => result.kind !== 'loss');
  const ordered = wins.map(result => result.marks.length).sort((a, b) => a - b);
  const byText = (kind: DailyResult['kind']) => Array.from({ length: 5 }, (_, i) =>
    wins.filter(result => result.kind === kind && result.marks.length === i + 1).length);
  return {
    started, finished: finishes.length, won: wins.length,
    share: finishes.length ? Math.round(100 * wins.length / finishes.length) : null,
    median: wins.length && wins.length * 2 > finishes.length
      ? (ordered[Math.floor((wins.length - 1) / 2)] + ordered[Math.floor(wins.length / 2)]) / 2 : null,
    byKind: { word: byText('word'), spend: byText('spend') },
    winningTexts: wins.flatMap(result => result.winningTexts)
  };
}

export type DailySummary = ReturnType<typeof summarizeDaily>;
