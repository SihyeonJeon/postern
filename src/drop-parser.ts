export type Setup = { content: string; question?: string; answer?: string; opens?: number; zone?: string };
const months = 'january february march april may june july august september october november december'.split(' ');
const zones: Record<string, string> = {
  UTC: 'UTC', GMT: 'UTC', KST: 'Asia/Seoul', 'SEOUL TIME': 'Asia/Seoul',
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

export function parseSetup(text: string, now: number): Setup | undefined {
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
      if (next) value = value.replace(/[;|]+$/, '').trim();
      if (!value || seen.has(label)) return;
      seen.add(label);
      if (label === 'keep') {
        if (setup.content) return;
        setup.content = value;
      } else if (label === 'ask') setup.question = value;
      else if (label === 'answer') setup.answer = value;
      else {
        const time = parseTime(value, now);
        if (!time) return;
        Object.assign(setup, time);
      }
    }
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
  if (!setup.content || Boolean(setup.question) !== Boolean(setup.answer) ||
      /(?:\b(?:ask\s+(?:him|her|them)|(?:the|correct) answer is|open\s+after|only after|not before)\b)/i.test(setup.content)) return;
  return setup;
}
