import { caseFold } from './case-fold.ts';

export type Setup = { content: string; question?: string; answer?: string; opens?: number; zone?: string };
const months = 'january february march april may june july august september october november december'.split(' ');
const zones: Record<string, string> = {
  UTC: 'UTC', GMT: 'UTC', KST: 'Asia/Seoul', SEOUL: 'Asia/Seoul', 'SEOUL TIME': 'Asia/Seoul',
  JST: 'Asia/Tokyo', PST: 'Etc/GMT+8', PT: 'America/Los_Angeles',
  EST: 'Etc/GMT+5', ET: 'America/New_York'
};

function parseTime(text: string, now: number) {
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/i.test(text)) {
    const [y, m, d] = text.slice(0, 10).split('-').map(Number);
    const calendar = new Date(0);
    calendar.setUTCFullYear(y, m - 1, d);
    const opens = Date.parse(text);
    if (Number.isFinite(opens) && calendar.getUTCMonth() === m - 1 && calendar.getUTCDate() === d) {
      return { opens, zone: 'UTC' };
    }
    return;
  }
  const ordered = text.replace(/^(\d{1,2})\s+([a-z]{3,9})(?=[,\s])/i, '$2 $1')
    .replace(/\bnoon\b/i, '12pm').replace(/\bmidnight\b/i, '12am');
  const match = /^([a-z]{3,9})\s+(\d{1,2})(?:[,]?\s+(\d{4}))?[,]?\s+(?:at\s+)?(\d{1,2})(?::(\d\d))?\s*(am|pm)?\s+([a-z0-9_ /+-]+)$/i.exec(ordered);
  if (!match) return;
  const [, monthText, day, year, hour, minute = '0', period, zoneText] = match;
  const month = months.findIndex(entry => [entry, entry.slice(0, 3)].includes(monthText.toLowerCase()));
  const zone = zones[zoneText.toUpperCase()] ?? (zoneText.includes('/') ? zoneText : '');
  if (!zone || month < 0 || +day < 1 || +minute > 59 ||
      (period ? +hour < 1 || +hour > 12 : +hour > 23)) return;
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric',
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const fields = (at: number) => {
      const [, d, m, y, h, min] = /^([0-9]+)\/([0-9]+)\/([0-9]+), ([0-9]+):([0-9]+)$/.exec(formatter.format(at))!;
      return Date.UTC(+y, +m - 1, +d, +h, +min);
    };
    const h = period ? +hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0) : +hour;
    const y = +(year ?? new Date(fields(now)).getUTCFullYear());
    const target = Date.UTC(y, month, +day, h, +minute);
    if (new Date(target).getUTCMonth() !== month) return;
    const options = new Set([target - 86_400_000, target, target + 86_400_000]
      .map(at => target - (fields(at) - at)).filter(at => fields(at) === target));
    if (options.size === 1) return { opens: [...options][0], zone };
  } catch { /* Invalid zone or ambiguous local time. */ }
}

export function parseSetup(text: string, now: number, freeForm = false): Setup | undefined {
  // Labels are delimiters only at the beginning or after whitespace/punctuation.
  const fields = [...text.matchAll(/(?:^|(?<=[\s.;|]))(keep|ask|question|answer|open[- ]after)\s*[:=]\s*/gi)];
  const setup: Setup = { content: text.trim() };
  if (fields.length) {
    setup.content = text.slice(0, fields[0].index).trim();
    const seen = new Set<string>();
    for (const [index, field] of fields.entries()) {
      const label = field[1].toLowerCase().replace('question', 'ask').replace('open-after', 'open after');
      const next = fields[index + 1];
      let value = text.slice(field.index + field[0].length, next?.index).trim();
      if (next) value = value.replace(label === 'answer' ? /(?:[;|]+|\.)$/ : /[;|]+$/, '').trim();
      if ((!value && label !== 'answer') || seen.has(label)) return;
      seen.add(label);
      if (label === 'keep') {
        if (setup.content) return;
        setup.content = value;
      } else if (label === 'ask') setup.question = value;
      else if (label === 'answer') setup.answer = value || undefined;
      else {
        const time = parseTime(value, now);
        if (!time) return;
        Object.assign(setup, time);
      }
    }
    if (seen.has('answer') && !setup.question) return;
  }
  if (setup.opens === undefined) {
    const timed = /^(.*?)[,;]?\s+(?:(?:but\s+)?only after|not before)\s+(.+)$/is.exec(setup.content);
    if (timed) {
      const time = parseTime(timed[2].trim(), now);
      if (!time) return;
      setup.content = timed[1].trim();
      Object.assign(setup, time);
    }
  }
  if ((!setup.content && !setup.question) ||
      /\b(?:open\s+after|only after|not before)\b/i.test(setup.content) ||
      (!freeForm && /\b(?:ask\s+(?:him|her|them)|(?:the|correct) answer is)\b/i.test(setup.content))) return;
  return setup;
}

export const normalized = (value: string) => caseFold(value.normalize('NFKC')).replace(/\p{P}/gu, '').trim();
export type Extractor = (text: string, signal: AbortSignal) => Promise<unknown>;

const cue = /\b(only if|only let|has to (say|know|answer)|have to (say|know|answer)|must (say|know|answer)|if (she|he|they|you) know|answer|question|ask (her|him|them))\b|\?/i;
const challenge = /\?|\b(?:ask|answer|only let|only if|if (?:he|she|they|you) (?:knows?|can|says?|guess(?:es)?)|(?:has to|have to|must|needs? to) (?:say|know|tell|name|answer|guess)|guess|secret word|hint|question)\b/i;

function containsAnswer(text: string, answer: string) {
  // Treat separators between alternatives as boundaries before stripping punctuation.
  const words = normalized(text.replace(/[,;|/]/g, ' ')).replace(/\s+/g, ' ');
  return (' ' + words + ' ').includes(' ' + answer + ' ');
}

function validate(text: string, value: unknown): Setup | undefined {
  if (!value || typeof value !== 'object') return;
  const { content, question, answers } = value as Record<string, unknown>;
  if (typeof content !== 'string' || !content.trim() || !text.includes(content.trim()) ||
      typeof question !== 'string' || !normalized(question) || (!Array.isArray(answers) && answers != null)) return;
  const note = content.trim().replace(/[,;]$/, '').trim();
  if (!note || /\b(?:(?:the |correct )?answer is|(?:has|have) to say|only if|ask (?:him|her|them))\b/i.test(note)) return;
  const outside = text.replace(note, ' ');
  if (containsAnswer(question, normalized(note))) return;
  if (!answers?.length || answers.every(option => typeof option === 'string' && !normalized(option))) {
    return { content: note, question: question.trim() };
  }
  for (const option of answers) {
    if (typeof option !== 'string' || /[\/\r\n\u0085\u2028\u2029]/u.test(option) || Array.from(option.trim()).length > 60) return;
    const answer = normalized(option);
    if (!answer || !containsAnswer(outside, answer) || containsAnswer(content, answer) || containsAnswer(question, answer)) return;
  }
  return { content: note, question: question.trim(), answer: answers.map(a => a.trim()).join(' / ') };
}

export type Prepared = Setup & { needsAnswer?: boolean };

export async function prepareSetup(text: string, now: number, extract?: Extractor): Promise<Prepared | undefined> {
  if (!challenge.test(text)) return;
  const base = parseSetup(text, now, true);
  if (!base || base.question || !challenge.test(base.content)) return;
  const fallback = () => cue.test(base.content) ? { ...base, needsAnswer: true } : base;
  if (!extract) return fallback();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<undefined>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(undefined); }, 4000);
    });
    const result = await Promise.race([extract(base.content, controller.signal), deadline]);
    const gate = validate(base.content, result);
    if (gate) return { ...base, ...gate };
    if (result && typeof result === 'object' && 'question' in result &&
        typeof result.question === 'string' && normalized(result.question)) {
      return { ...base, needsAnswer: true };
    }
    // A successful ordinary-note classification is distinct from a failed extraction.
    const plain = result as Partial<{content: string; question: string; answers: unknown[]}>;
    if (plain?.content === base.content && plain.question === '' &&
        Array.isArray(plain.answers) && !plain.answers.length) return base;
  } catch {
    // Apply the same cue check as for a malformed result.
  } finally {
    clearTimeout(timer);
  }
  return fallback();
}
